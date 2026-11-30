import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAudioTrial } from "../scripts/audio-context-layer";
import { OpenAIAudioProvider } from "../src/server/context-layer/audio-provider";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pcl-audio-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

// Tiny synthetic PCM silence; network calls below are intercepted, never sent to OpenAI.
function wav() {
  const bytes = Buffer.alloc(204);
  bytes.write("RIFF");
  bytes.writeUInt32LE(196, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(160, 40);
  return bytes;
}
async function fixture() {
  const file = join(directory, "synthetic.wav");
  await writeFile(file, wav());
  return {
    file,
    output: join(directory, "report.json"),
    scope: "project:synthetic",
    task: "整理合成事项",
    occurredAt: null,
  };
}
function mockProvider(empty = false) {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        segments: [
          { text: "我下周提交合成原型。", start: 0, end: 1, speaker: "A" },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  events: empty
                    ? []
                    : [
                        {
                          title: "合成原型",
                          summary: "未知说话人讨论原型。",
                          evidence: [
                            { segmentIndex: 0, quote: "我下周提交合成原型。" },
                          ],
                          observations: [
                            {
                              kind: "open_loop",
                              subject: "合成项目",
                              value: "下周提交原型",
                              future: null,
                            },
                          ],
                        },
                      ],
                }),
              },
            ],
          },
        ],
      }),
    );
  return {
    fetcher,
    provider: new OpenAIAudioProvider({
      apiKey: "synthetic-test-key",
      model: "gpt-6-luna",
      fetch: fetcher,
    }),
  };
}

describe("local audio inspection runner", () => {
  it("runs file → HTTP adapter → DB → State/Context → private report with synthetic provider responses", async () => {
    const options = await fixture();
    const { fetcher, provider } = mockProvider();
    const result = await runAudioTrial(options, provider);
    expect(result).toMatchObject({
      status: "completed",
      captures: 1,
      memoryObjects: 2,
    });
    const report = JSON.parse(await readFile(options.output, "utf8"));
    expect(report).toMatchObject({
      format: "personal-context-audio-inspection-v1",
      mode: "isolated_local_inspection",
      input: { bytes: 204 },
      job: { processorVersion: "audio-v3", understandingModel: "gpt-6-luna" },
    });
    expect(report.state.entries[0]).toMatchObject({
      confirmation: "unconfirmed",
      confidence: { band: "low" },
      dueAt: null,
    });
    expect(report.captures[0].data.occurredAt).toBeNull();
    expect(report.context.content).toContain("合成项目");
    expect((await stat(options.output)).mode & 0o777).toBe(0o600);
    expect(await readFile(options.file)).toEqual(wav());
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(report)).not.toContain("synthetic-test-key");
    expect(report.job).not.toHaveProperty("bytes");
  });

  it("preserves the transcript for inspection when understanding produces no usable event", async () => {
    const options = await fixture();
    const { provider } = mockProvider(true);
    expect(await runAudioTrial(options, provider)).toMatchObject({
      status: "failed",
      errorCode: "no_events",
    });
    const report = JSON.parse(await readFile(options.output, "utf8"));
    expect(report.job.transcript.segments).toHaveLength(1);
    expect(report.memory).toEqual([]);
    expect(report.context.coverage).toBe("partial");
  });

  it("never overwrites an existing report or calls the provider if output exists", async () => {
    const options = await fixture();
    const { fetcher, provider } = mockProvider();
    await writeFile(options.output, "keep original");
    await expect(runAudioTrial(options, provider)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await readFile(options.output, "utf8")).toBe("keep original");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects missing credentials and invalid dates without network access", async () => {
    const options = await fixture();
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      runAudioTrial(
        options,
        new OpenAIAudioProvider({ apiKey: "", fetch: fetcher }),
      ),
    ).rejects.toMatchObject({ code: "audio_config_missing" });
    await expect(
      runAudioTrial(
        { ...options, occurredAt: "tomorrow" },
        new OpenAIAudioProvider({ apiKey: "synthetic", fetch: fetcher }),
      ),
    ).rejects.toMatchObject({ code: "invalid_trial_options" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
