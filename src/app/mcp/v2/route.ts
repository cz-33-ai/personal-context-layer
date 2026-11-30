import { initializedDatabase, errorResponse } from "@/server/http";
import { handleMcp } from "@/server/mcp";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handler(request: Request) {
  try {
    return await handleMcp(request, await initializedDatabase(), "pcl-v2");
  } catch (error) {
    return errorResponse(error);
  }
}
export {
  handler as GET,
  handler as POST,
  handler as DELETE,
  handler as OPTIONS,
};
