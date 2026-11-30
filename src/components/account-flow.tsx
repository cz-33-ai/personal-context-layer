"use client";

import { useState } from "react";
import Link from "next/link";
import { Orbit, Loader2, CheckCircle2 } from "lucide-react";

export default function AccountFlow({
  mode,
  token = "",
}: {
  mode: "forgot" | "reset" | "verify";
  token?: string;
}) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState("");
  const title = {
    forgot: "找回你的个人空间",
    reset: "设置新的密码",
    verify: "验证你的邮箱",
  }[mode];
  async function submit() {
    setError("");
    if (mode === "reset" && password !== confirmation) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    try {
      const path =
        mode === "forgot"
          ? "password/reset-request"
          : mode === "reset"
            ? "password/reset"
            : "email/verify";
      const response = await fetch(`/api/auth/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mode === "forgot"
            ? { email }
            : mode === "reset"
              ? { token, password }
              : { token },
        ),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "请求未完成，请稍后重试");
      setMessage(
        mode === "verify"
          ? "邮箱已验证。可以返回个人空间继续工作。"
          : data.message,
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="consent-page">
      <div className="consent-card">
        <span className="brand-mark">
          <Orbit size={26} />
        </span>
        <h1>{title}</h1>
        {message ? (
          <div className="account-success">
            <CheckCircle2 size={24} />
            <p role="status">{message}</p>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className="form-intro">
              {mode === "forgot"
                ? "输入注册邮箱，我们会发送一次性密码重置链接。"
                : mode === "reset"
                  ? "新密码至少 12 位。重置后，已有登录和客户端授权会被撤销。"
                  : "点击确认，验证邮件链接对应的邮箱。这一步不会授权任何 AI 客户端。"}
            </p>
            {mode === "forgot" && (
              <label>
                注册邮箱
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  maxLength={254}
                />
              </label>
            )}
            {mode === "reset" && (
              <>
                <label>
                  新密码
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={256}
                  />
                </label>
                <label>
                  再次输入
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                    required
                    minLength={12}
                    maxLength={256}
                  />
                </label>
              </>
            )}
            {mode !== "forgot" && !token && (
              <p className="form-error">链接中缺少验证信息，请重新申请邮件。</p>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="primary full"
              disabled={busy || (mode !== "forgot" && !token)}
            >
              {busy && <Loader2 size={17} className="spin" />}
              {mode === "forgot"
                ? "发送重置链接"
                : mode === "reset"
                  ? "保存新密码"
                  : "确认验证邮箱"}
            </button>
          </form>
        )}
        <Link className="text-link" href="/">
          {mode === "reset" && message ? "返回登录" : "返回个人空间"}
        </Link>
      </div>
    </div>
  );
}
