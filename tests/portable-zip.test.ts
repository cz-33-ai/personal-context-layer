import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { PortabilityService } from "../src/server/context-layer/portability";
import { AudioService } from "../src/server/context-layer/audio";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { portableArchiveMaxBytes } from "../src/shared/portable-archive";
import type { PortableBundle } from "../src/shared/portability";
import type { Actor } from "../src/shared/types";
let db: Database, bundle: PortableBundle, archive: Uint8Array;
beforeAll(async () => {
  db = await createTestDatabase();
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [id, `${id}@example.test`],
  );
  const actor: Actor = {
    ownerId: id,
    scopes: ["all"],
    operations: ["read", "manage"],
  };
  const provider = {
    understandingModel: "synthetic",
    transcribe: async () => {
      throw Error("must not call");
    },
    understand: async () => {
      throw Error("must not call");
    },
  };
  await new AudioService(db, provider).ingest(actor, {
    bytes: new Uint8Array([0, 1, 127, 128, 255]),
    filename: "synthetic.wav",
    scope: "work",
    occurredAt: "2026-10-12T04:00:00Z",
    idempotencyKey: "synthetic-audio",
  });
  bundle = await new PortabilityService(db).export(actor);
  archive = encodePortableZip(bundle);
});
afterAll(async () => {
  await db.close?.();
});
function mutated(fn: (b: Buffer, c: number, e: number) => void) {
  const b = Buffer.from(archive),
    e = b.length - 22,
    c = b.readUInt32LE(e + 16);
  fn(b, c, e);
  return b;
}
describe("bounded canonical ZIP STORE envelope", () => {
  it("preserves every manifest, NDJSON and original media byte", () => {
    const result = decodePortableZip(archive);
    expect(result).toEqual(bundle);
    expect(
      result.files.find((f) => f.path.startsWith("media/"))?.bytes,
    ).toEqual(new Uint8Array([0, 1, 127, 128, 255]));
  });
  it.each([
    "compression",
    "encryption",
    "descriptor",
    "zip64",
    "multidisk",
    "comment",
    "extra",
    "symlink",
    "offset",
    "crc",
    "length",
    "local_name",
    "unsafe_path",
    "central_signature",
    "local_signature",
    "central_count",
  ])("rejects %s even when a ZIP header claims compatibility", (kind) => {
    const input = mutated((b, c, e) => {
      if (kind === "compression") {
        b.writeUInt16LE(8, 8);
        b.writeUInt16LE(8, c + 10);
      }
      if (kind === "encryption") {
        b.writeUInt16LE(0x801, 6);
        b.writeUInt16LE(0x801, c + 8);
      }
      if (kind === "descriptor") {
        b.writeUInt16LE(0x808, 6);
        b.writeUInt16LE(0x808, c + 8);
      }
      if (kind === "zip64") {
        b.writeUInt16LE(45, 4);
        b.writeUInt16LE(45, c + 6);
      }
      if (kind === "multidisk") b.writeUInt16LE(1, e + 4);
      if (kind === "comment") b.writeUInt16LE(1, e + 20);
      if (kind === "extra") b.writeUInt16LE(1, c + 30);
      if (kind === "symlink") b.writeUInt32LE(0xa1ff0000, c + 38);
      if (kind === "offset") b.writeUInt32LE(1, c + 42);
      if (kind === "crc") b[b.readUInt16LE(26) + 30] ^= 1;
      if (kind === "length") b.writeUInt32LE(b.readUInt32LE(18) + 1, 18);
      if (kind === "local_name") b[30] = 120;
      if (kind === "unsafe_path") {
        b.write("../ifest.json", 30, "ascii");
        b.write("../ifest.json", c + 46, "ascii");
      }
      if (kind === "central_signature") b.writeUInt32LE(0, c);
      if (kind === "local_signature") b.writeUInt32LE(0, 0);
      if (kind === "central_count") {
        b.writeUInt16LE(0, e + 8);
        b.writeUInt16LE(0, e + 10);
      }
    });
    expect(() => decodePortableZip(input)).toThrow(
      expect.objectContaining({ code: "portable_archive_invalid" }),
    );
  });
  it("refuses tails, truncation and prepended executable data", () => {
    for (const b of [
      archive.subarray(0, 10),
      archive.subarray(0, archive.length - 1),
      Buffer.concat([archive, Buffer.from([0])]),
      Buffer.concat([Buffer.from([0]), archive]),
    ])
      expect(() => decodePortableZip(b)).toThrow(
        expect.objectContaining({ code: "portable_archive_invalid" }),
      );
  });
  it("rejects duplicate entries before returning a bundle", () => {
    const source = Buffer.from(archive),
      end = source.length - 22,
      central = source.readUInt32LE(end + 16);
    const firstSize = 30 + source.readUInt16LE(26) + source.readUInt32LE(22),
      first = source.subarray(0, firstSize);
    const n = source.readUInt16LE(end + 10),
      entries: Buffer[] = [];
    let c = central;
    for (let i = 0; i < n; i++) {
      const size = 46 + source.readUInt16LE(c + 28),
        entry = Buffer.from(source.subarray(c, c + size));
      entry.writeUInt32LE(entry.readUInt32LE(42) + firstSize, 42);
      entries.push(entry);
      c += size;
    }
    const duplicate = Buffer.from(entries[0]);
    duplicate.writeUInt32LE(0, 42);
    const directory = Buffer.concat([duplicate, ...entries]),
      footer = Buffer.from(source.subarray(end));
    footer.writeUInt16LE(n + 1, 8);
    footer.writeUInt16LE(n + 1, 10);
    footer.writeUInt32LE(directory.length, 12);
    footer.writeUInt32LE(central + firstSize, 16);
    expect(() =>
      decodePortableZip(
        Buffer.concat([first, source.subarray(0, central), directory, footer]),
      ),
    ).toThrow(expect.objectContaining({ code: "portable_archive_invalid" }));
  });
  it("rejects declared metadata excess before allocating the payload", () => {
    const bad = mutated((b, c) => {
      b.writeUInt32LE(1048577, c + 20);
      b.writeUInt32LE(1048577, c + 24);
    });
    expect(() => decodePortableZip(bad)).toThrow(
      expect.objectContaining({ code: "portable_archive_limit" }),
    );
  });
  it("refuses the global envelope limit before parsing", () => {
    expect(() =>
      decodePortableZip(new Uint8Array(portableArchiveMaxBytes + 1)),
    ).toThrow(expect.objectContaining({ code: "portable_archive_limit" }));
  });
  it("encoder cannot make an invalid logical package look complete", () => {
    expect(() => encodePortableZip({ files: bundle.files.slice(1) })).toThrow();
  });
});
