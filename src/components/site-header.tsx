import Link from "next/link";
import { BarChart3, History, ShieldCheck, UserRound } from "lucide-react";
import { createClient } from "@/lib/supabase/server";

export async function SiteHeader() {
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims as { sub?: string; email?: string } | undefined;
  const signedIn = Boolean(claims?.sub);
  const email = typeof claims?.email === "string" ? claims.email : "";
  const accountLabel = email.includes("@") ? email.split("@")[0] : email || "Account";

  return (
    <header className="site-header">
      <div className="shell header-inner">
        <Link className="brand" href="/" aria-label="Churning home"><span className="brand-mark">C</span><span>CHURNING</span><i>beta</i></Link>
        <nav aria-label="Primary navigation">
          <Link href={signedIn ? "/questionnaire" : "/auth?next=/questionnaire"}>{signedIn ? "My Profile" : "Get Started"}</Link>
          <Link href="/my-plan"><BarChart3 size={14} /> My Accounts</Link>
          <Link href="/opportunities">Bank Bonuses</Link>
          {signedIn ? <Link href="/history"><History size={14} /> History</Link> : null}
          <Link href="/research-standards"><ShieldCheck size={14} /> Safety</Link>
        </nav>
        <div className="header-actions">
          {signedIn
            ? <Link className="header-signin" href="/my-plan"><UserRound size={15} /> {accountLabel}</Link>
            : <Link className="header-signin" href="/auth">Sign in</Link>}
          {signedIn && <Link href="/auth">Switch account</Link>}
        </div>
      </div>
    </header>
  );
}
