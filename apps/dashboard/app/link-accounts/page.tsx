import { redirect } from "next/navigation";
import { loginPathFor } from "@/lib/auth/next-path";
import { AppShell } from "@/components/AppShell";
import { RiotLinkPanel } from "@/components/RiotLinkPanel";
import { getCurrentAdmin } from "@/lib/auth/current-admin";

// AppShell reads live DB rows; without this Next prerenders the page at build
// time and `next start` would serve a frozen snapshot.
export const dynamic = "force-dynamic";

export default async function LinkAccountsPage() {
  const currentAdmin = await getCurrentAdmin();
  if (!currentAdmin) {
    redirect(loginPathFor("/link-accounts"));
  }

  return (
    <AppShell
      activeNav="link-accounts"
      pageTitle="라이엇 계정 연결"
      pageDesc="디스코드 회원에게 라이엇 계정을 붙입니다"
      desktopOnly
    >
      <div className="px-7 pb-10 pt-6">
        <RiotLinkPanel />
      </div>
    </AppShell>
  );
}
