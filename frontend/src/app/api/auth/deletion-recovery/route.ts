import { NextRequest, NextResponse } from "next/server";
import { DELETION_RECOVERY_COOKIE_NAME } from "@/lib/auth-cookies";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const hasPendingRecovery = Boolean(
    request.cookies.get(DELETION_RECOVERY_COOKIE_NAME)?.value,
  );
  return NextResponse.json(
    { hasPendingRecovery },
    { headers: { "Cache-Control": "no-store" } },
  );
}
