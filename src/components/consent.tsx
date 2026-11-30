"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Orbit, ShieldCheck, Loader2 } from "lucide-react";
type ConsentRequest = {
  clientName: string;
  redirectUri: string;
  requestId: string;
  requestedScopes: string[];
  availableScopes: string[];
  operations: string[];
  dataContract?: "legacy" | "pcl-v2";
  resource?: string;
};
export default function Consent() {
  const router = useRouter();
  const [data, setData] = useState<ConsentRequest | null>(null),
    [scopes, setScopes] = useState<string[]>([]),
    [operations, setOperations] = useState<string[]>(["read"]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`/api/oauth/request${window.location.search}`)
      .then(async (response) => {
        const payload = await response.json();
        if (response.status === 401) {
          router.replace(
            `/?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`,
          );
          return;
        }
        if (!response.ok) throw new Error(payload.error);
        setData(payload);
        setScopes(payload.requestedScopes);
        setOperations(
          payload.operations.includes("read") ? ["read"] : payload.operations,
        );
      })
      .catch((error) => setError(error.message));
  }, [router]);
  async function approve(approved: boolean) {
    if (!data) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/oauth/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: data.requestId,
          scopes,
          operations,
          approved,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      window.location.href = result.redirect;
    } catch (error) {
      setError((error as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="consent-page">
      <div className="consent-card">
        <span className="brand-mark">
          <Orbit size={26} />
        </span>
        <h1>连接你的个人上下文</h1>
        {!data && !error ? (
          <Loader2 className="spin" />
        ) : (
          data && (
            <>
              <p>
                <strong>{data.clientName}</strong>{" "}
                希望访问你的上下文。选择允许的范围，之后可随时撤销。
              </p>
              <p className="consent-note consent-destination">
                授权返回至 <strong>{new URL(data.redirectUri).origin}</strong>
                。客户端名称由接入方提供，请核对这个地址。
              </p>
              {data.dataContract === "pcl-v2" && (
                <div className="consent-contract">
                  <strong>新版本连接</strong>
                  <p>
                    读取最新任务约束，提交待你核对的成果。旧连接权限不会自动沿用；资料正式切换前业务读取仍暂停。
                  </p>
                  <p className="consent-resource">
                    访问地址：<span>{data.resource}</span>
                  </p>
                </div>
              )}
              <div className="consent-options">
                {data.requestedScopes.map((scope) => (
                  <label key={scope}>
                    <input
                      type="checkbox"
                      checked={scopes.includes(scope)}
                      onChange={(e) =>
                        setScopes(
                          e.target.checked
                            ? [...scopes, scope]
                            : scopes.filter((value) => value !== scope),
                        )
                      }
                    />
                    {scope === "personal"
                      ? "私人上下文"
                      : scope === "work"
                        ? "工作上下文"
                        : scope.replace("project:", "项目 · ")}
                  </label>
                ))}
              </div>
              <div className="consent-options">
                {data.operations.includes("read") && (
                  <label>
                    <input type="checkbox" checked readOnly /> 读取选中范围的
                    上下文
                  </label>
                )}
                {data.operations.includes("propose") && (
                  <label>
                    <input
                      type="checkbox"
                      checked={operations.includes("propose")}
                      onChange={(e) =>
                        setOperations(
                          e.target.checked
                            ? [...new Set([...operations, "propose"])]
                            : operations.filter((value) => value !== "propose"),
                        )
                      }
                    />{" "}
                    {data.dataContract === "pcl-v2"
                      ? "提交成果草稿（仍需你核对）"
                      : "提议更新（仍需你核对）"}
                  </label>
                )}
              </div>
              <p className="consent-note">
                <ShieldCheck size={16} /> 此授权不包含删除账户或完整导出权限。
              </p>
              <div className="modal-actions">
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => void approve(false)}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy || !scopes.length}
                  onClick={() => void approve(true)}
                >
                  允许连接
                </button>
              </div>
            </>
          )
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <Link href="/" className="text-link">
          返回个人空间
        </Link>
      </div>
    </div>
  );
}
