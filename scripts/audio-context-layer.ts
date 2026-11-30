import { createHash, randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { AudioProvider } from "../src/shared/audio";
import type { Actor } from "../src/shared/types";
import { DomainError } from "../src/server/core";
import { createTestDatabase } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import {
  MAX_AUDIO_BYTES,
  OpenAIAudioProvider,
  validateAudioInput,
} from "../src/server/context-layer/audio-provider";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { requireScope } from "../src/server/context-layer/common";

interface TrialOptions {
  file: string;
  output: string;
  scope: string;
  task: string;
  occurredAt: string | null;
  sourceTimezone?: string | null;
}

/** Local inspection run, deliberately independent of the product database and account credentials. */
export async function runAudioTrial(
  options: TrialOptions,
  provider?: AudioProvider,
) {
  const actor: Actor = {
    ownerId: randomUUID(),
    scopes: ["all"],
    operations: ["read", "manage"],
  };
  requireScope(actor, options.scope);
  if (
    !options.task.trim() ||
    options.task.length > 20_000 ||
    !z.iso
      .datetime({ offset: true })
      .max(40)
      .nullable()
      .safeParse(options.occurredAt).success ||
    !z
      .string()
      .trim()
      .min(1)
      .max(100)
      .nullable()
      .optional()
      .safeParse(options.sourceTimezone).success
  )
    throw new DomainError(
      400,
      "任务或录音起点格式不正确，请检查参数。",
      "invalid_trial_options",
    );
  const selectedProvider = provider ?? new OpenAIAudioProvider();
  if (selectedProvider instanceof OpenAIAudioProvider)
    selectedProvider.assertConfigured();
  const handle = await open(resolve(options.file), "r");
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_AUDIO_BYTES)
      throw new DomainError(
        400,
        "录音必须是非空文件且小于 25 MB。",
        "invalid_audio",
      );
    // Read a fixed bound even if the file grows after stat.
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset !== stat.size)
      throw new DomainError(
        409,
        "录音文件在读取时发生变化，请重试。",
        "audio_file_changed",
      );
    bytes = buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
  validateAudioInput({ bytes, filename: basename(options.file) });
  const output = resolve(options.output);
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  // Refuse overwriting both user documents and earlier inspection reports before any provider call.
  const db = await createTestDatabase();
  let reportFile: Awaited<ReturnType<typeof open>> | undefined;
  try {
    reportFile = await open(output, "wx", 0o600);
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unusable-local-trial','Local audio inspection')",
      [actor.ownerId, `${actor.ownerId}@example.invalid`],
    );
    const audio = new AudioService(db, selectedProvider);
    const queued = await audio.ingest(actor, {
      bytes,
      filename: basename(options.file),
      scope: options.scope,
      occurredAt: options.occurredAt,
      sourceTimezone: options.sourceTimezone ?? null,
      idempotencyKey: randomUUID(),
    });
    const result = await audio.process(actor, queued.id);
    const memory = new MemoryService(db);
    const state = new StateService(db);
    const captures = await Promise.all(
      result.captureIds.map((id) => memory.getCapture(actor, id)),
    );
    const report = {
      format: "personal-context-audio-inspection-v1",
      generatedAt: new Date().toISOString(),
      mode: "isolated_local_inspection",
      input: {
        filename: basename(options.file),
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      provider:
        selectedProvider instanceof OpenAIAudioProvider
          ? { name: "OpenAI", understandingModel: selectedProvider.model }
          : { name: "injected_provider" },
      limitations: [
        "检查结果不等于完整可恢复账户备份，未保存原始音频",
        "说话人标签尚未绑定用户身份",
        "仅逐字段候选使用有限时间解析；缺时区/可靠锚点仍未决，所有推断未经核对",
        "Context 当前按 scope 组装，尚未实现语义任务编排",
      ],
      job: result,
      captures,
      memory: await memory.listMemory(actor, options.scope),
      state: await state.getState(actor, options.scope),
      context: await state.getContext(actor, {
        task: options.task,
        scope: options.scope,
        budget: 5000,
      }),
    };
    await reportFile.writeFile(JSON.stringify(report, null, 2) + "\n");
    return {
      output,
      status: result.status,
      errorCode: result.errorCode,
      captures: captures.length,
      memoryObjects: report.memory.length,
    };
  } finally {
    await reportFile?.close();
    await db.close?.();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      output: { type: "string" },
      scope: { type: "string", default: "personal" },
      task: { type: "string", default: "整理录音中当前需要关注的事项" },
      "occurred-at": { type: "string" },
      "source-timezone": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(`用法：npm run trial:audio -- --file /absolute/path/recording.m4a [--scope project:demo] [--occurred-at 2026-10-03T09:00:00+08:00] [--source-timezone +08:00] [--output /absolute/path/report.json]
运行会把指定音频和转录发送到 OpenAI，需要在 .env.local 配置 OPENAI_API_KEY。
结果写入私有检查文件；不写入现有产品数据库，不覆盖已有文件。未提供录音起点时保持发生时间未知；未提供来源时区时不猜测本地日期。`);
    return;
  }
  if (!values.file)
    throw new DomainError(
      400,
      "请用 --file 指定一段录音，或使用 --help。",
      "audio_file_required",
    );
  const result = await runAudioTrial({
    file: values.file,
    output:
      values.output ?? `.data/audio-trials/${Date.now()}-${randomUUID()}.json`,
    scope: values.scope!,
    task: values.task!,
    occurredAt: values["occurred-at"] ?? null,
    sourceTimezone: values["source-timezone"] ?? null,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "completed") process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof DomainError
        ? `${error.code}: ${error.message}`
        : "无法读取录音或创建检查文件，请检查路径、文件是否已存在和访问权限。",
    );
    process.exitCode = 1;
  });
}
