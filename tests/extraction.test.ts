import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Source } from "../src/shared/types";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  extractSource,
  extractWithRules,
  getExtractionMode,
  validateExtraction,
} from "../src/server/extraction";
import { processNextJob, processSourceJob } from "../src/server/worker";

const source = (
  content = "我偏好简体中文回复。\n计划完成跨客户端迁移。",
  ownerId = "owner-a",
): Source => ({
  id: "source-a",
  ownerId,
  title: "合成测试材料",
  content,
  scope: "work",
  capturedAt: "2026-10-01T00:00:00.000Z",
  contentHash: "synthetic-hash",
  status: "active",
});

const candidate = (quote = "我偏好简体中文回复。") => ({
  kind: "preference",
  subject: "回复语言",
  value: quote,
  status: "active",
  evidenceKind: "source_record",
  evidenceQuote: quote,
  validFrom: null,
  validUntil: null,
});

function providerResponse(candidates: unknown[]) {
  return new Response(
    JSON.stringify({
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: JSON.stringify({ candidates }) },
          ],
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

beforeEach(() => vi.stubEnv("OPENAI_API_KEY", ""));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("evidence-bounded extraction", () => {
  it("runs a deterministic labelled rule mode with exact evidence and tentative commitments", () => {
    expect(getExtractionMode()).toBe("RULE");
    const result = extractWithRules(source());
    expect(result.mode).toBe("RULE");
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0].evidenceQuote).toBe("我偏好简体中文回复。");
    expect(result.candidates[1]).toMatchObject({
      kind: "commitment",
      status: "open",
      evidenceKind: "source_record",
    });
  });

  it("keeps explicit example records while omitting fictional boilerplate and generic mentions", () => {
    const text =
      "这是一份虚构的产品讨论示例。\n项目：Personal Context 云端产品。当前目标是让用户在不同 AI 工具之间继续同一项工作。\n偏好：产品界面使用简体中文，反馈要简短清晰。\n承诺：本周完成两个 AI 客户端的上下文接入验证。\n产品通常需要理解用户。";
    const result = extractWithRules(source(text));
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates.map((item) => item.kind)).toEqual([
      "project",
      "preference",
      "commitment",
    ]);
    expect(result.candidates[0].subject).toBe("Personal Context 云端产品");
    expect(result.candidates[0].evidenceQuote).toContain("当前目标是");
    expect(
      result.candidates.every((item) => text.includes(item.evidenceQuote)),
    ).toBe(true);
  });

  it("rejects fabricated quotes, impossible dates, and ungrounded calendar dates", () => {
    expect(() =>
      validateExtraction(
        { candidates: [candidate("不存在的引文")] },
        source().content,
      ),
    ).toThrow(/quote/);
    expect(() =>
      validateExtraction(
        { candidates: [{ ...candidate(), validFrom: "2026-02-30" }] },
        source().content,
      ),
    ).toThrow();
    expect(() =>
      validateExtraction(
        { candidates: [{ ...candidate(), validFrom: "2026-10-01" }] },
        source().content,
      ),
    ).toThrow(/grounded/);
  });

  it("accepts explicit Chinese calendar dates and rejects reversed timeframes", () => {
    const quote = "2026年10月19日开始项目。";
    expect(
      validateExtraction(
        { candidates: [{ ...candidate(quote), validFrom: "2026-10-19" }] },
        quote,
      )[0].validFrom,
    ).toBe("2026-10-19");
    expect(() =>
      validateExtraction(
        {
          candidates: [
            {
              ...candidate(quote),
              validFrom: "2026-10-19",
              validUntil: "2026-10-18",
            },
          ],
        },
        quote,
      ),
    ).toThrow();
    expect(() =>
      validateExtraction(
        {
          candidates: [
            {
              ...candidate(quote),
              validFrom: "2026-10-19",
              validUntil: "2026-10-19",
            },
          ],
        },
        quote,
      ),
    ).toThrow(/exclusive end/);
  });

  it("uses strict Responses output, disables response storage, and enables stable-prefix caching", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-model-key");
    vi.stubEnv("OPENAI_MODEL", "gpt-6-luna");
    const fetch = vi.fn().mockResolvedValue(providerResponse([candidate()]));
    vi.stubGlobal("fetch", fetch);
    const result = await extractSource(source());
    expect(result.mode).toBe("OPENAI");
    const [url, request] = fetch.mock.calls[0];
    const body = JSON.parse(request.body);
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(body).toMatchObject({
      model: "gpt-6-luna",
      store: false,
      prompt_cache_options: { mode: "implicit", ttl: "30m" },
      text: { format: { type: "json_schema", strict: true } },
    });
    expect(body.input[0].content).not.toContain(source().content);
    expect(body.input[1].content).not.toContain(source().ownerId);
  });

  it("does not downgrade provider failures into rule-mode output", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-model-key");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("private upstream error", { status: 401 }),
        ),
    );
    await expect(extractSource(source())).rejects.toMatchObject({
      retryable: false,
      message: "Model service returned HTTP 401",
    });
  });
});

describe("durable scoped worker", () => {
  let db: Database;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.close?.();
  });
  beforeEach(async () => {
    await db.query("TRUNCATE TABLE users CASCADE");
  });

  async function queued(ownerId = "owner-a", content = source().content) {
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unused-test-hash','Synthetic') ON CONFLICT DO NOTHING",
      [ownerId, `${ownerId}@example.test`],
    );
    await db.query(
      "INSERT INTO context_state(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
      [ownerId],
    );
    const sourceId = randomUUID(),
      jobId = randomUUID();
    await db.query(
      `INSERT INTO context_sources(id,owner_id,title,content,scope,content_hash)
      VALUES($1,$2,'Synthetic test source',$3,'work',$4)`,
      [sourceId, ownerId, content, sourceId],
    );
    await db.query(
      "INSERT INTO context_jobs(id,owner_id,source_id) VALUES($1,$2,$3)",
      [jobId, ownerId, sourceId],
    );
    return { ownerId, sourceId, jobId };
  }

  it("creates review proposals once and never auto-confirms source content", async () => {
    const job = await queued();
    expect(await processSourceJob(db, job.jobId, job.ownerId)).toBe(true);
    expect(await processSourceJob(db, job.jobId, job.ownerId)).toBe(false);
    const proposals = await db.query<{
      status: string;
      payload: Record<string, unknown>;
    }>("SELECT status,payload FROM context_proposals");
    expect(proposals.rows).toHaveLength(2);
    expect(
      proposals.rows.every(
        (item) =>
          item.status === "pending" &&
          item.payload.evidenceKind === "source_record",
      ),
    ).toBe(true);
    expect((await db.query("SELECT id FROM context_items")).rowCount).toBe(0);
    expect(
      (await db.query<{ status: string }>("SELECT status FROM context_jobs"))
        .rows[0].status,
    ).toBe("completed");
  });

  it("does not allow an authenticated caller to process another owner's source", async () => {
    const job = await queued();
    expect(await processSourceJob(db, job.jobId, "owner-b")).toBe(false);
    expect(
      (await db.query<{ status: string }>("SELECT status FROM context_jobs"))
        .rows[0].status,
    ).toBe("queued");
    expect((await db.query("SELECT id FROM context_proposals")).rowCount).toBe(
      0,
    );
  });

  it("reserves each user's extraction quota atomically before processing", async () => {
    vi.stubEnv("CONTEXT_EXTRACTION_MONTHLY_LIMIT", "1");
    const first = await queued(),
      second = await queued();
    await Promise.all([
      processSourceJob(db, first.jobId, first.ownerId),
      processSourceJob(db, second.jobId, second.ownerId),
    ]);
    const jobs = await db.query<{ status: string; error: string | null }>(
      "SELECT status,error FROM context_jobs ORDER BY id",
    );
    expect(jobs.rows.filter((job) => job.status === "completed")).toHaveLength(
      1,
    );
    expect(
      jobs.rows.filter(
        (job) => job.error === "Monthly extraction quota reached",
      ),
    ).toHaveLength(1);
    expect(
      (
        await db.query<{ extraction_used: number }>(
          "SELECT extraction_used FROM context_usage",
        )
      ).rows[0].extraction_used,
    ).toBe(1);
    const other = await queued("owner-b");
    await processSourceJob(db, other.jobId, other.ownerId);
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM context_jobs WHERE id=$1",
          [other.jobId],
        )
      ).rows[0].status,
    ).toBe("completed");
  });

  it("bounds provider retries and retains safe errors without private upstream text", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-model-key");
    const fetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response("private input should not be logged", { status: 429 }),
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const job = await queued();
    for (let attempt = 0; attempt < 3; attempt++) {
      await db.query("UPDATE context_jobs SET available_at=now() WHERE id=$1", [
        job.jobId,
      ]);
      await processNextJob(db);
    }
    const status = (
      await db.query<{ status: string; attempts: number; error: string }>(
        "SELECT status,attempts,error FROM context_jobs",
      )
    ).rows[0];
    expect(status).toEqual({
      status: "failed",
      attempts: 3,
      error: "Model service returned HTTP 429",
    });
    expect(await processNextJob(db)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rechecks deletion after provider work so deleted evidence cannot reappear", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-model-key");
    const job = await queued();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        await db.query(
          "DELETE FROM context_sources WHERE id=$1 AND owner_id=$2",
          [job.sourceId, job.ownerId],
        );
        return providerResponse([candidate()]);
      }),
    );
    await processSourceJob(db, job.jobId, job.ownerId);
    expect((await db.query("SELECT id FROM context_jobs")).rowCount).toBe(0);
    expect((await db.query("SELECT id FROM context_proposals")).rowCount).toBe(
      0,
    );
  });

  it("recovers stale leases and rejects a late result from a superseded attempt", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-model-key");
    const job = await queued();
    let releaseFirst: (response: Response) => void = () => {
      throw new Error("First request was not started");
    };
    let started: () => void = () => {
      throw new Error("Start signal was not initialized");
    };
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => {
          started();
          return new Promise<Response>((resolve) => {
            releaseFirst = resolve;
          });
        })
        .mockResolvedValueOnce(
          providerResponse([candidate("计划完成跨客户端迁移。")]),
        ),
    );
    const first = processSourceJob(db, job.jobId, job.ownerId);
    await firstStarted;
    await db.query(
      "UPDATE context_jobs SET locked_at=now()-interval '10 minutes' WHERE id=$1",
      [job.jobId],
    );
    await processSourceJob(db, job.jobId, job.ownerId);
    releaseFirst(providerResponse([candidate()]));
    await first;
    expect(
      (
        await db.query<{
          status: string;
          attempts: number;
          lease_token: string | null;
        }>("SELECT status,attempts,lease_token FROM context_jobs")
      ).rows[0],
    ).toEqual({ status: "completed", attempts: 2, lease_token: null });
    const proposals = await db.query<{ payload: { value: string } }>(
      "SELECT payload FROM context_proposals",
    );
    expect(proposals.rows).toHaveLength(1);
    expect(proposals.rows[0].payload.value).toBe("计划完成跨客户端迁移。");
  });
});
