import { initializedDatabase, errorResponse } from "@/server/http";
import { routeOAuth } from "@/server/oauth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ action: string }> },
) {
  try {
    return (
      (await routeOAuth(
        request,
        `/oauth/${(await params).action}`,
        await initializedDatabase(),
      )) || new Response("Not found", { status: 404 })
    );
  } catch (error) {
    return errorResponse(error);
  }
}
