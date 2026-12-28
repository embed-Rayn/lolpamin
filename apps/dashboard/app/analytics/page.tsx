import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { AnalyticsScreen } from "@/components/analytics/AnalyticsScreen";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import { loginPathFor } from "@/lib/auth/next-path";
import { prisma } from "@/lib/prisma";
import { getAnalyticsData, parseAnalyticsFilter } from "@/lib/queries/analytics";

// AppShell and the query both read live rows; without this next build bakes a snapshot.
export const dynamic = "force-dynamic";

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  if (!(await getCurrentAdmin())) redirect(loginPathFor("/analytics"));
  const data = await getAnalyticsData(prisma, parseAnalyticsFilter(searchParams));

  return (
    <AppShell activeNav="analytics" pageTitle="분석" pageDesc="내전 참여 추이 · 티어대 · 챙길 회원" desktopOnly>
      {/* No key: switching mode or period must keep the minimum games, tier basis and band. */}
      <AnalyticsScreen data={data} />
    </AppShell>
  );
}
