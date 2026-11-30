import { handleApi } from "@/server/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handler(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return handleApi(request, `/${(await params).path.join("/")}`);
}
export { handler as GET, handler as POST, handler as PATCH, handler as DELETE };
