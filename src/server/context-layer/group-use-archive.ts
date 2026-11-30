import type {
  MemoryRecord,
  MemoryRef,
  CaptureRecord,
} from "../../shared/context-layer";
import type { GroupUsePayload } from "../../shared/group-use";
import type { Manifest, PortableRecord } from "./portable-format";
import { projectIdentity } from "./identity";
import { exactQuote } from "./mentions";
import { hash } from "./common";

/** Bounded historical identity reconstruction. Archive descriptions grant no runtime authority. */
export function validateGroupUseArchive(
  records: PortableRecord[],
  manifest: Manifest,
  invalid: (code?: string) => never,
) {
  const rows = (type: string) =>
    records.filter((r) => r.type === type).map((r) => r.data);
  const versions = rows("pcl_object_versions").map(
    (r) => r.snapshot as unknown as MemoryRecord,
  );
  const uses = versions.filter(
    (r): r is MemoryRecord & { payload: GroupUsePayload } =>
      r.payload.kind === "group_use",
  );
  if (!uses.length) return;
  if (
    manifest.schema_version < 22 ||
    ![
      "stage-e2-5",
      "stage-e2-6",
      "stage-e2-7",
      "stage-e2-8",
      "stage-e2-9",
      "stage-e2-10",
      "stage-e2-11",
      "stage-e2-12",
      "stage-e2-13",
      "stage-e2-14",
      "stage-e2-15",
    ].includes(manifest.policies.projector)
  )
    invalid();
  const captures = rows("pcl_capture_versions");
  const commits = rows("pcl_commits");
  const links = rows("pcl_audio_capture_links");
  const current = new Map(rows("pcl_objects").map((r) => [r.id, r]));
  const groups = new Map<string, typeof uses>();
  for (const r of uses) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
  const cache = new Map<string, ReturnType<typeof projectIdentity>>();
  function view(scope: string, at: number) {
    const key = `${scope}@${at}`;
    const prior = cache.get(key);
    if (prior) return prior;
    const selected = new Map<string, MemoryRecord>();
    for (const r of versions)
      if (
        r.scope === scope &&
        r.commitSequence <= at &&
        (!selected.has(r.id) || selected.get(r.id)!.revision < r.revision)
      )
        selected.set(r.id, r);
    const corrected = new Set<string>();
    for (const r of selected.values())
      if (
        r.payload.kind === "future_item" &&
        r.payload.lineage?.kind === "source_correction"
      )
        corrected.add(r.payload.lineage.prior.objectId);
    const sourceVersions = new Map<string, number>(),
      audioVersions = new Map<string, number>();
    for (const c of commits)
      if (Number(c.sequence) <= at) {
        if (
          ["ingest_capture", "ingest_owner_decision"].includes(
            String(c.operation),
          )
        )
          sourceVersions.set(
            String(c.target_id),
            Math.max(
              sourceVersions.get(String(c.target_id)) ?? 0,
              Number(c.target_revision),
            ),
          );
        if (["ingest_audio", "revise_audio"].includes(String(c.operation)))
          audioVersions.set(
            String(c.target_id),
            Math.max(
              audioVersions.get(String(c.target_id)) ?? 0,
              Number(c.target_revision),
            ),
          );
      }
    function valid(
      r: MemoryRecord,
      path = new Set<string>(),
      seen = new Set<string>(),
    ): boolean {
      if (
        path.has(r.id) ||
        path.size >= 32 ||
        seen.size >= 512 ||
        corrected.has(r.id) ||
        (at === manifest.head.sequence &&
          current.get(r.id)?.superseded === true) ||
        (r.payload.kind === "group_use" && r.payload.status !== "active")
      )
        return false;
      seen.add(r.id);
      const next = new Set([...path, r.id]);
      const okay =
        r.payload.kind === "event"
          ? r.sourceRefs.length > 0 &&
            r.sourceRefs.every((s) => {
              const c = captures.find(
                (c) =>
                  c.capture_id === s.captureId && c.revision === s.revision,
              );
              const data = c?.data as CaptureRecord["data"] | undefined;
              const link = links.find(
                (l) =>
                  l.capture_id === s.captureId &&
                  l.capture_revision === s.revision,
              );
              return (
                !!data &&
                data.scope === scope &&
                (r.payload.kind !== "event" ||
                  r.payload.attribution !== "user" ||
                  data.speaker === "user") &&
                sourceVersions.get(s.captureId) === s.revision &&
                exactQuote(data.text, s) &&
                (!link ||
                  !audioVersions.has(String(link.audio_id)) ||
                  audioVersions.get(String(link.audio_id)) ===
                    link.audio_revision)
              );
            })
          : r.derivedFrom.length > 0 &&
            r.derivedFrom.every((d) => {
              const dependency = selected.get(d.objectId);
              return (
                !!dependency &&
                dependency.revision === d.revision &&
                valid(dependency, next, seen)
              );
            });
      return okay;
    }
    const projected = projectIdentity(
      [...selected.values()]
        .filter(
          (r) =>
            r.payload.kind === "entity" ||
            r.payload.kind === "identity_decision",
        )
        .map((r) => ({
          ...r,
          dependenciesValid: valid(r),
          superseded:
            corrected.has(r.id) ||
            (at === manifest.head.sequence &&
              current.get(r.id)?.superseded === true),
        })),
      scope,
    );
    cache.set(key, projected);
    return projected;
  }
  const refsHash = (refs: MemoryRef[]) =>
    hash([...refs].sort((a, b) => a.objectId.localeCompare(b.objectId)));
  for (const history of groups.values()) {
    history.sort((a, b) => a.revision - b.revision);
    const first = history[0],
      p = first.payload;
    if (
      first.revision !== 1 ||
      p.status !== "active" ||
      p.exitReason ||
      p.withdrawalEvent ||
      p.reference.scope !== first.scope ||
      history.length > 2 ||
      p.reference.members.length + p.reference.decisions.length > 30
    )
      invalid();
    const registered = view(first.scope, first.commitSequence);
    if (
      !registered.complete ||
      !registered.groups.some((g) => hash(g.ref) === hash(p.reference))
    )
      invalid();
    for (const r of history) {
      const v = r.payload;
      const expected = [
        ...p.reference.members,
        ...p.reference.decisions,
        p.decisionEvent,
        ...(v.withdrawalEvent ? [v.withdrawalEvent] : []),
      ];
      if (
        hash(v.reference) !== hash(p.reference) ||
        hash(v.decisionEvent) !== hash(p.decisionEvent) ||
        r.scope !== first.scope ||
        refsHash(r.derivedFrom) !== refsHash(expected) ||
        new Set(expected.map((e) => e.objectId)).size !== expected.length ||
        (r.revision > 1 &&
          (v.status !== "retired" ||
            !v.exitReason ||
            (v.exitReason === "owner_withdrawal") !== !!v.withdrawalEvent))
      )
        invalid();
      for (const ref of [
        v.decisionEvent,
        ...(v.withdrawalEvent ? [v.withdrawalEvent] : []),
      ]) {
        const e = versions.find(
          (e) => e.id === ref.objectId && e.revision === ref.revision,
        );
        if (
          !e ||
          e.payload.kind !== "event" ||
          e.payload.attribution !== "user" ||
          e.commitSequence >= r.commitSequence ||
          e.sourceRefs.length !== 1 ||
          e.derivedFrom.length !== 0
        )
          invalid();
        const source = e.sourceRefs[0];
        const capture = captures.find(
          (c) =>
            c.capture_id === source.captureId && c.revision === source.revision,
        );
        const data = capture?.data as CaptureRecord["data"] | undefined;
        if (
          !data ||
          data.speaker !== "user" ||
          data.text !== source.quote ||
          e.payload.text !== source.quote
        )
          invalid();
      }
    }
    // An active registration cannot survive an intervening expansion and later contraction.
    if (history.at(-1)!.payload.status === "active") {
      const points = new Set<number>([manifest.head.sequence]);
      const relevant = new Set([
        ...versions.filter((r) => r.scope === first.scope).map((r) => r.id),
        ...captures
          .filter(
            (c) => (c.data as CaptureRecord["data"]).scope === first.scope,
          )
          .map((c) => String(c.capture_id)),
        ...rows("pcl_audio")
          .filter((a) => a.scope === first.scope)
          .map((a) => String(a.id)),
      ]);
      for (const c of commits)
        if (
          Number(c.sequence) > first.commitSequence &&
          relevant.has(String(c.target_id))
        )
          points.add(Number(c.sequence));
      if (points.size > 1024) invalid("portable_limit_exceeded");
      for (const at of points) {
        const currentView = view(first.scope, at);
        if (
          !currentView.complete ||
          !currentView.groups.some((g) => hash(g.ref) === hash(p.reference))
        )
          invalid();
      }
    }
  }
}
