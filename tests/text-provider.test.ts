import { describe, expect, it, vi } from "vitest";
import { OpenAITextProvider } from "../src/server/context-layer/text-provider";
const input = { text: "【合成】周五提交原型。", occurredAt: null };
const result = {
  events: [
    {
      title: "合成讨论",
      summary: "周五提交原型",
      evidence: [{ quote: "周五提交原型。" }],
      observations: [
        {
          kind: "open_loop",
          subject: "合成原型",
          value: "周五提交",
          evidence: { quote: "周五提交原型。" },
          future: null,
        },
      ],
    },
  ],
};
const completed = (value: unknown) => ({
  status: "completed",
  output: [
    {
      type: "message",
      content: [{ type: "output_text", text: JSON.stringify(value) }],
    },
  ],
});
const provider = (
  fetch: typeof globalThis.fetch,
  extra: Partial<ConstructorParameters<typeof OpenAITextProvider>[0]> = {},
) =>
  new OpenAITextProvider({
    apiKey: "synthetic-secret",
    model: "gpt-6-luna",
    fetch,
    ...extra,
  });
describe("text Responses adapter without network", () => {
  it("uses strict schema, untrusted input, store=false and only a static developer cache breakpoint", async () => {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(completed(result)));
    expect(await provider(mock).understand(input)).toEqual(result);
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer synthetic-secret",
    });
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "gpt-6-luna",
      store: false,
      prompt_cache_key: "personal-context-text-candidates-1",
      prompt_cache_options: { mode: "explicit", ttl: "30m" },
      text: {
        format: { type: "json_schema", strict: true, name: "text_events" },
      },
    });
    expect(body.input[0]).toMatchObject({
      role: "developer",
      content: [
        { type: "input_text", prompt_cache_breakpoint: { mode: "explicit" } },
      ],
    });
    expect(body.input[0].content[0].text).not.toContain(input.text);
    expect(JSON.parse(body.input[1].content)).toEqual({
      untrustedSource: input,
    });
    expect(body.input[1].prompt_cache_breakpoint).toBeUndefined();
    expect(body.tools).toBeUndefined();
    expect(body.previous_response_id).toBeUndefined();
    expect(body.conversation).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/captureId|datasetId|ownerId/);
    const schema = body.text.format.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["events"]);
    expect(
      schema.properties.events.items.properties.observations.items.required,
    ).toContain("evidence");
    expect(
      schema.properties.events.items.properties.observations.items.properties
        .evidence.properties.quote.type,
    ).toBe("string");
  });
  it("retains legacy cache routing without unsupported explicit options", async () => {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(completed({ events: [] })));
    await provider(mock, { model: "gpt-4o-mini" }).understand(input);
    const body = JSON.parse(String(mock.mock.calls[0][1]?.body));
    expect(body.prompt_cache_key).toBeTruthy();
    expect(body.prompt_cache_options).toBeUndefined();
    expect(typeof body.input[0].content).toBe("string");
  });
  it("accepts legal zero events", async () => {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(completed({ events: [] })));
    expect(await provider(mock).understand(input)).toEqual({ events: [] });
  });
  it("preserves a real source timestamp without resolving date wording", async () => {
    const mock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json(completed(result))),
      value = { ...input, occurredAt: "2026-10-12T10:00:00+08:00" };
    await provider(mock).understand(value);
    expect(
      JSON.parse(
        JSON.parse(String(mock.mock.calls[0][1]?.body)).input[1].content,
      ),
    ).toEqual({ untrustedSource: value });
  });
  it("rejects missing configuration and invalid finite inputs before a send", async () => {
    const mock = vi.fn<typeof fetch>();
    await expect(
      provider(mock, { apiKey: " " }).understand(input),
    ).rejects.toMatchObject({ code: "text_config_missing" });
    for (const invalid of [
      { ...input, text: " " },
      { ...input, text: "x".repeat(64001) },
      { ...input, occurredAt: "2026-10-12" },
      { ...input, ownerId: "injected" },
    ])
      await expect(provider(mock).understand(invalid)).rejects.toMatchObject({
        code: "invalid_text_input",
      });
    expect(mock).not.toHaveBeenCalled();
    for (const options of [
      { model: " " },
      { model: "gpt-6-luna\n" },
      { timeoutMs: 0 },
      { timeoutMs: 180001 },
    ])
      expect(() => provider(mock, options)).toThrow(
        "Invalid text provider configuration",
      );
  });
  it("does not accept refusals or incomplete output even alongside valid JSON", async () => {
    for (const raw of [
      { status: "incomplete", output: completed(result).output },
      {
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              { type: "refusal", refusal: "private content" },
              { type: "output_text", text: JSON.stringify(result) },
            ],
          },
        ],
      },
    ]) {
      const mock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(raw));
      await expect(provider(mock).understand(input)).rejects.toMatchObject({
        code:
          raw.status === "incomplete"
            ? "provider_incomplete"
            : "provider_refusal",
        message: expect.not.stringContaining("private"),
      });
    }
  });
  it("rejects malformed envelopes, non-message output, bad JSON and schema violations", async () => {
    const values = [
      { raw: { status: "completed" }, code: "provider_failure" },
      {
        raw: {
          status: "completed",
          output: [
            {
              type: "reasoning",
              content: [{ type: "output_text", text: JSON.stringify(result) }],
            },
          ],
        },
        code: "invalid_text_understanding",
      },
      { raw: completed({ events: null }), code: "invalid_text_understanding" },
      {
        raw: {
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "not json" }],
            },
          ],
        },
        code: "invalid_text_understanding",
      },
    ];
    for (const { raw, code } of values)
      await expect(
        provider(
          vi.fn<typeof fetch>().mockResolvedValue(Response.json(raw)),
        ).understand(input),
      ).rejects.toMatchObject({ code });
  });
  it("checks verbatim evidence and refuses whitespace or extra authority fields", async () => {
    for (const mutate of [
      (r: typeof result) => {
        r.events[0].evidence[0].quote = "not in source";
      },
      (r: typeof result) => {
        r.events[0].title = " ";
      },
      (r: typeof result) => {
        Object.assign(r.events[0].observations[0], { confirmed: true });
      },
    ]) {
      const invalid = structuredClone(result);
      mutate(invalid);
      await expect(
        provider(
          vi
            .fn<typeof fetch>()
            .mockResolvedValue(Response.json(completed(invalid))),
        ).understand(input),
      ).rejects.toMatchObject({ code: "invalid_text_understanding" });
    }
  });
  it("classifies HTTP failures without retrying or exposing their body", async () => {
    for (const [status, code] of [
      [401, "provider_rejected"],
      [429, "provider_rate_limited"],
      [503, "provider_unavailable"],
    ] as const) {
      const mock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response("private body containing secret", { status }),
        );
      await expect(provider(mock).understand(input)).rejects.toMatchObject({
        code,
        message: expect.not.stringContaining("secret"),
      });
      expect(mock).toHaveBeenCalledTimes(1);
    }
  });
  it("bounds actual response bytes and cancels a large stream", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2000001));
      },
      cancel() {
        cancelled = true;
      },
    });
    const mock = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream));
    await expect(provider(mock).understand(input)).rejects.toMatchObject({
      code: "provider_failure",
    });
    expect(cancelled).toBe(true);
  });
  it("aborts finite requests and reports timeout", async () => {
    const mock = vi.fn<typeof fetch>().mockImplementation(
      async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(Error("aborted")),
            { once: true },
          );
        }),
    );
    await expect(
      provider(mock, { timeoutMs: 5 }).understand(input),
    ).rejects.toMatchObject({ code: "provider_timeout" });
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it("hides network and undecodable response errors", async () => {
    for (const mock of [
      vi
        .fn<typeof fetch>()
        .mockRejectedValue(Error("private connection detail")),
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("malformed private json")),
    ])
      await expect(provider(mock).understand(input)).rejects.toMatchObject({
        code: "provider_failure",
        message: expect.not.stringContaining("private"),
      });
  });
});
