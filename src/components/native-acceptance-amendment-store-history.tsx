"use client";
import { useEffect, useRef, useState } from "react";
import type {
  AmendmentStoreLocator,
  AmendmentStoreLocatorResponse,
} from "../shared/acceptance-amendment-store-locator";
import {
  matchedStoreLocator,
  type AmendmentStoreBinding,
} from "../shared/acceptance-amendment-store-client";
import { workspaceApi } from "./workspace-api";
export default function NativeAmendmentStoreHistory({
  binding,
  locator,
  onLocated,
}: {
  binding: AmendmentStoreBinding;
  locator: AmendmentStoreLocator;
  onLocated: (
    response: AmendmentStoreLocatorResponse,
    locator: AmendmentStoreLocator,
  ) => Promise<void>;
}) {
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  const serial = useRef(0),
    abort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      ++serial.current;
      abort.current?.abort();
    },
    [],
  );
  return (
    <section className="native-review" role="status">
      <h3>核对这次材料保存的结果</h3>
      <p>
        本页只保留不含正文的原命令定位。这里只查询历史，不重新保存或消费材料；未找到仍可能在途。
      </p>
      <button
        type="button"
        className="secondary"
        disabled={pending}
        onClick={async () => {
          const id = ++serial.current,
            controller = new AbortController();
          abort.current = controller;
          setPending(true);
          setMessage("");
          try {
            const value = await workspaceApi(
              "/v2/workspace/business-sources/acceptance-amendment-store-locator",
              "POST",
              locator,
              controller.signal,
            );
            const response = await matchedStoreLocator(value, binding, locator);
            if (id !== serial.current) return;
            if (!response) throw Error();
            if (response.status === "history_not_found") {
              setMessage(
                "暂未找到，原保存仍可能在途。定位已保留，请稍后只读核对，不会换新命令重试。",
              );
              return;
            }
            await onLocated(response, locator);
          } catch {
            if (id === serial.current)
              setMessage(
                "暂不能确认原保存结果，定位已保留。请稍后核对；查询失败不表示原保存失败。",
              );
          } finally {
            if (id === serial.current) setPending(false);
          }
        }}
      >
        只查询本次材料保存历史
      </button>
      {message && <p>{message}</p>}
      <details>
        <summary>原命令定位明细</summary>
        <p>
          {locator.scope} · {locator.idempotencyKey}
        </p>
      </details>
    </section>
  );
}
