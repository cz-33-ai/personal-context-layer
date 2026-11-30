import { initializedDatabase, errorResponse } from "@/server/http";
import { routeOAuth } from "@/server/oauth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  try {
    return (
      (await routeOAuth(
        request,
        `/.well-known/${(await params).path.join("/")}`,
        await initializedDatabase(),
      )) || new Response("Not found", { status: 404 })
    );
  } catch (error) {
    return errorResponse(error);
  }
}
