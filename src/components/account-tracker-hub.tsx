"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CalendarClock, CheckCircle2, ChevronRight, Plus, Save, ShieldAlert, Wallet, X } from "lucide-react";
import { accountDeadline } from "@/lib/account-deadline";
import { RewardTracker } from "@/components/reward-tracker";
import { MissionQuickActions } from "@/components/mission-quick-actions";
import { money, numberValue, addDaysIso } from "@/lib/plan-math";
import { createClient } from "@/lib/supabase/client";
import type { FinancialProfile, Mission, Opportunity, TrackedCashAccount } from "@/lib/types";

function localDate() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

function formatDate(date?: string | null) {
  if (!date) return "N/A";
  const parsed = new Date(date.slice(0, 10) + "T12:00:00");
  if (!Number.isFinite(parsed.getTime())) return "N/A";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(parsed);
}

function missionProgress(mission: Mission) {
  const steps = mission.mission_steps || [];
  const opportunity = mission.opportunity;

  const ddTarget = Math.max(
    numberValue(opportunity?.direct_deposit_required),
    numberValue(steps.find((step) => step.step_type === "direct_deposit")?.target_amount),
  );
  if (ddTarget > 0) {
    const current = numberValue(steps.find((step) => step.step_type === "direct_deposit")?.current_amount);
    return Math.max(0, Math.min(100, Math.round((current / ddTarget) * 100)));
  }

  const balanceTarget = Math.max(
    numberValue(opportunity?.required_balance),
    numberValue(opportunity?.min_opening_deposit),
    numberValue(steps.find((step) => step.step_type === "hold")?.target_amount),
  );
  if (balanceTarget > 0) {
    const tracked = Math.max(
      numberValue(mission.amount_committed),
      numberValue(steps.find((step) => step.step_type === "hold")?.current_amount),
    );
    return Math.max(0, Math.min(100, Math.round((tracked / balanceTarget) * 100)));
  }

  if (!steps.length) return 0;
  const qualifyingSteps = steps.filter((step) => step.step_type !== "bonus_received");
  const denominator = qualifyingSteps.length || steps.length;
  const completed = (qualifyingSteps.length ? qualifyingSteps : steps).filter((step) => step.is_complete).length;
  return Math.max(0, Math.min(100, Math.round((completed / denominator) * 100)));
}

function nextMissionDate(mission: Mission) {
  return [mission.qualification_deadline, mission.payout_due_date, mission.safe_close_review_date]
    .filter((value): value is string => Boolean(value && value >= localDate())).sort()[0]
    || mission.safe_close_review_date || mission.payout_due_date || mission.qualification_deadline || null;
}

function isEnded(account: TrackedCashAccount) {
  return Boolean(account.promotional_end_date && account.promotional_end_date.slice(0, 10) <= localDate());
}

function accountRate(account: TrackedCashAccount) {
  if (isEnded(account)) {
    const confirmed = account.confirmed_post_promo_apy;
    const published = account.published_standard_apy;
    if (published != null && account.published_rate_asof && (!account.apy_last_confirmed_at || account.published_rate_asof > account.apy_last_confirmed_at.slice(0, 10))) {
      return Number(published).toFixed(2) + "% published · checked " + formatDate(account.published_rate_asof) + " · confirm in bank";
    }
    return confirmed != null ? Number(confirmed).toFixed(2) + "% last entered " + formatDate(account.apy_last_confirmed_at) : "New APY needs confirmation";
  }
  const known = account.promotional_apy ?? account.current_apy;
  return known != null ? Number(known).toFixed(2) + "% APY" : "APY not entered";
}

function sortKey(date?: string | null, ended = false) {
  return ended ? "0000-00-00" : (date || "9999-12-31").slice(0, 10);
}

function accountBadge(opportunity?: Opportunity | null, urgent = false, afterReward = false) {
  if (urgent) return { text: "Rotate", tone: "red", reason: "The promotional benefit ended. Review the current rate and alternatives." };
  const fee = numberValue(opportunity?.monthly_fee);
  if (fee <= 0) return { text: "$0 fee", tone: "green", reason: "No stored monthly maintenance fee." };
  if (afterReward) return { text: "Review close", tone: "red", reason: `${money.format(fee)}/mo stored fee after the reward stage. Review current terms and the safe-close date before closing.` };
  if (opportunity?.fee_waiver_summary) return { text: "Fee check", tone: "amber", reason: `${money.format(fee)}/mo stored fee. A waiver may apply; review the current conditions.` };
  return { text: "Review close", tone: "red", reason: `${money.format(fee)}/mo stored fee. Review the safe-close date after the reward posts.` };
}

export function AccountTrackerHub({
  emailReady,
  missions,
  accounts,
  opportunities,
  profile,
}: {
  missions: Mission[];
  emailReady: boolean;
  accounts: TrackedCashAccount[];
  opportunities: Opportunity[];
  profile: FinancialProfile;
}) {
  const router = useRouter();
  const [localAccounts, setLocalAccounts] = useState(accounts);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [offerId, setOfferId] = useState("");
  const [institution, setInstitution] = useState("");
  const [productName, setProductName] = useState("");
  const [kind, setKind] = useState<TrackedCashAccount["account_kind"]>("hysa");
  const [balance, setBalance] = useState("");
  const [rate, setRate] = useState("");
  const [promoStart, setPromoStart] = useState("");
  const [promoEnd, setPromoEnd] = useState("");
  const [publishedRate, setPublishedRate] = useState("");
  const [publishedRateAsOf, setPublishedRateAsOf] = useState("");
  const [emails, setEmails] = useState(false);
  const [editBalance, setEditBalance] = useState("");
  const [editApy, setEditApy] = useState("");
  const [editDD, setEditDD] = useState("");
  const [editMissionBalance, setEditMissionBalance] = useState("");
  const [editFundedAt, setEditFundedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState("");
  const [error, setError] = useState("");

  const selectedAccount = localAccounts.find((account) => account.id === selectedAccountId) || null;
  const selectedMission = missions.find((mission) => mission.id === selectedMissionId) || null;
  const liveMissions = missions.filter((mission) => !["complete", "cancelled"].includes(mission.status));
  const activeAccounts = localAccounts.filter((account) => account.status === "active");
  const catalog = opportunities.filter((item) => ["hysa", "checking_bonus", "savings_bonus"].includes(item.category));
  const opportunityById = useMemo(() => new Map(opportunities.map((item) => [item.id, item])), [opportunities]);
  const hasTrackedHysa = activeAccounts.some((account) => account.account_kind === "hysa");

  const cards = useMemo(() => {
    const tracked = activeAccounts.map((account) => {
      const urgent = isEnded(account);
      const badge = accountBadge(account.opportunity_id ? opportunityById.get(account.opportunity_id) : null, urgent);
      return {
        key: "acct:" + account.id,
        kind: "account" as const,
        id: account.id,
        institution: account.institution,
        typeLabel: account.account_kind === "hysa" ? "HYSA" : account.account_kind === "savings_bonus" ? "Savings bonus" : account.account_kind === "direct_deposit" ? "Direct deposit" : account.account_kind === "checking" ? "Checking" : "Cash account",
        name: account.product_name,
        date: account.promotional_end_date || null,
        progressLabel: null,
        progressDetail: null,
        urgent,
        value: account.balance ? money.format(numberValue(account.balance)) : "Balance N/A",
        subtitle: isEnded(account) ? "Benefit ended " + formatDate(account.promotional_end_date) + " · " + accountRate(account) : accountRate(account) + (account.promotional_end_date ? " · ends " + formatDate(account.promotional_end_date) : " · no end date"),
        progress: null as number | null,
        badgeText: badge.text,
        badgeTone: badge.tone,
        badgeReason: badge.reason,
        priority: account.account_kind === "hysa" ? (urgent ? 0 : 1) : 2,
      };
    });
    const baseline = !hasTrackedHysa && numberValue(profile.savings_cash) > 0 ? [{
      key: "baseline:savings",
      kind: "baseline" as const,
      id: "baseline:savings",
      institution: "Current savings",
      typeLabel: "Savings / HYSA",
      name: "Savings / HYSA",
      date: null,
      progressLabel: null,
        progressDetail: null,
      urgent: false,
      value: money.format(numberValue(profile.savings_cash)),
      subtitle: numberValue(profile.current_hysa_apy).toFixed(2) + "% APY · expiration N/A",
      progress: null as number | null,
      badgeText: "Add dates",
      badgeTone: "amber",
      badgeReason: "Track the bank and promotion dates so Churning can warn you when the rate changes.",
      priority: 1,
    }] : [];
    const active = liveMissions.map((mission) => {
      const afterReward = ["bonus_received", "safe_to_close"].includes(mission.status) || Boolean(mission.safe_close_review_date && mission.safe_close_review_date.slice(0, 10) <= localDate());
      const badge = accountBadge(mission.opportunity || null, false, afterReward);
      const ddStep = (mission.mission_steps || []).find((step) => step.step_type === "direct_deposit");
      const ddTarget = numberValue(ddStep?.target_amount) || numberValue(mission.opportunity?.direct_deposit_required);
      const ddCurrent = numberValue(ddStep?.current_amount);
      const isDd = numberValue(mission.opportunity?.direct_deposit_required) > 0;
      const isSavingsBonus = mission.opportunity?.category === "savings_bonus";
      const deadline = accountDeadline(mission, localDate());
      return {
        key: "mission:" + mission.id,
        kind: "mission" as const,
        id: mission.id,
        institution: mission.institution,
        typeLabel: isDd ? "DD / checking bonus" : isSavingsBonus ? "Savings bonus" : "Bonus account",
        name: mission.title,
        date: nextMissionDate(mission),
        progressLabel: deadline.label,
        progressDetail: deadline.detail,
        urgent: false,
        value: isDd
          ? `${money.format(ddCurrent)} / ${money.format(ddTarget)} DD`
          : isSavingsBonus
            ? money.format(numberValue(mission.amount_committed))
            : money.format(numberValue(mission.expected_bonus) + numberValue(mission.expected_interest)),
        subtitle: isDd
          ? `${money.format(numberValue(mission.expected_bonus))} reward · ${nextMissionDate(mission) ? formatDate(nextMissionDate(mission)) + " next check" : "dates needed"}`
          : isSavingsBonus
            ? `${money.format(numberValue(mission.expected_bonus))} reward · ${nextMissionDate(mission) ? formatDate(nextMissionDate(mission)) + " next check" : "dates needed"}`
            : formatDate(nextMissionDate(mission)) + " next check",
        progress: missionProgress(mission),
        badgeText: badge.text,
        badgeTone: badge.tone,
        badgeReason: badge.reason,
        priority: 2,
      };
    });
    return [...tracked, ...baseline, ...active].sort((a, b) => a.priority - b.priority || sortKey(a.date, a.urgent).localeCompare(sortKey(b.date, b.urgent)));
  }, [localAccounts, missions, hasTrackedHysa, opportunityById, profile.savings_cash, profile.current_hysa_apy]);

  function onPromotionStart(value: string) {
    setPromoStart(value);
    const chosen = catalog.find((item) => item.id === offerId);
    if (value && chosen?.benefit_duration_days) {
      const d = new Date(value + "T12:00:00");
      d.setDate(d.getDate() + Number(chosen.benefit_duration_days));
      setPromoEnd([d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"));
    }
  }

  function pickOffer(id: string) {
    setOfferId(id);
    const selected = catalog.find((item) => item.id === id);
    if (!selected) return;
    setInstitution(selected.institution);
    setProductName(selected.product_name);
    setKind(selected.category === "hysa" ? "hysa" : selected.category === "savings_bonus" ? "savings_bonus" : "checking");
    setRate(selected.apy && numberValue(selected.apy) > 0 ? String(selected.apy) : "");
    setPublishedRate(selected.standard_apy_after_benefit != null ? String(selected.standard_apy_after_benefit) : "");
    setPublishedRateAsOf(selected.last_verified_at?.slice(0, 10) || "");
    if (promoStart && selected.benefit_duration_days) {
      const d = new Date(promoStart + "T12:00:00");
      d.setDate(d.getDate() + Number(selected.benefit_duration_days));
      setPromoEnd([d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"));
    }
  }

  async function userId() {
    const supabase = createClient();
    const { data } = await supabase.auth.getClaims();
    return data?.claims?.sub || null;
  }

  async function addAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const uid = await userId();
    if (!uid || !institution.trim() || !productName.trim()) {
      setError("Enter a bank and product name, and sign in first.");
      setSaving(false);
      return;
    }
    const selected = catalog.find((item) => item.id === offerId);
    const entry = {
      user_id: uid,
      opportunity_id: selected?.id || null,
      institution: institution.trim(),
      product_name: productName.trim(),
      account_kind: kind,
      balance: Number(balance) || 0,
      current_apy: !promoEnd && rate !== "" ? Number(rate) : null,
      promotional_apy: promoEnd && rate !== "" ? Number(rate) : null,
      promotional_start_date: promoStart || null,
      promotional_end_date: promoEnd || null,
      published_standard_apy: publishedRate === "" ? null : Number(publishedRate),
      published_rate_asof: publishedRateAsOf || null,
      email_reminders_enabled: emails,
      status: "active",
    };
    const { data, error: dbError } = await createClient().from("tracked_cash_accounts").insert(entry).select("*").single();
    if (dbError || !data) {
      setError(dbError?.message || "Account could not be saved.");
    } else {
      setLocalAccounts((current) => [...current, data as TrackedCashAccount]);
      setSavedNotice("Account saved. Come back after a payday or deposit to update progress.");
      setAdding(false);
      setOfferId("");
      setInstitution("");
      setProductName("");
      setBalance("");
      setPromoStart("");
      setPromoEnd("");
      setRate("");
      setPublishedRate("");
      setPublishedRateAsOf("");
      setEmails(false);
      router.refresh();
    }
    setSaving(false);
  }

  function openBaselineSavings() {
    setError("");
    setOfferId("");
    setInstitution("");
    setProductName("Savings account");
    setKind("hysa");
    setBalance(String(numberValue(profile.savings_cash) || ""));
    setRate(numberValue(profile.current_hysa_apy) > 0 ? String(profile.current_hysa_apy) : "");
    setPromoStart("");
    setPromoEnd("");
    setPublishedRate("");
    setPublishedRateAsOf("");
    setAdding(true);
  }

  function openAccount(id: string) {
    const a = localAccounts.find((item) => item.id === id);
    if (!a) return;
    setError("");
    setSavedNotice("");
    setEditBalance(String(a.balance || ""));
    setEditApy(a.confirmed_post_promo_apy != null ? String(a.confirmed_post_promo_apy) : a.current_apy != null ? String(a.current_apy) : "");
    setEditDD("");
    setEditMissionBalance("");
    setSelectedAccountId(id);
  }

  async function updateAccount(patch: Record<string, unknown>, applyToPlanTotal = false) {
    if (!selectedAccount) return;
    setSaving(true);
    setError("");
    const uid = await userId();
    if (!uid) { setSaving(false); setError("Please sign in again."); return; }
    const { data, error: dbError } = await createClient().from("tracked_cash_accounts").update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", selectedAccount.id).eq("user_id", uid).select("*").single();
    if (dbError || !data) setError(dbError?.message || "Could not save.");
    else {
      setLocalAccounts((current) => current.map((item) => item.id === selectedAccount.id ? data as TrackedCashAccount : item));
      if (applyToPlanTotal && typeof patch.balance === "number") {
        const supabase = createClient();
        const { data: financial } = await supabase.from("financial_profiles").select("checking_cash,savings_cash").eq("user_id", uid).maybeSingle();
        if (financial) {
          const savings = ["hysa", "savings_bonus"].includes(selectedAccount.account_kind)
            ? patch.balance : numberValue(financial.savings_cash);
          const checking = ["checking", "direct_deposit"].includes(selectedAccount.account_kind)
            ? patch.balance : numberValue(financial.checking_cash);
          const { error: profileError } = await supabase.from("financial_profiles")
            .update({ savings_cash: savings, checking_cash: checking, total_cash: savings + checking, updated_at: new Date().toISOString() })
            .eq("user_id", uid);
          if (profileError) setError("Account balance saved, but My Accounts totals could not update: " + profileError.message);
        }
      }
      setSavedNotice("Account update saved.");
      router.refresh();
    }
    setSaving(false);
  }

  async function setMissionReminders(mission: Mission, enabled: boolean) {
    setSaving(true);
    setError("");
    try {
      const { error } = await createClient().from("missions")
        .update({ email_reminders_enabled: enabled })
        .eq("id", mission.id).eq("user_id", mission.user_id).select("id").single();
      if (error) throw error;
      setSavedNotice(enabled ? "Reminder preference saved." : "Reminders turned off.");
      router.refresh();
    } catch {
      setError("Could not save the reminder preference. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function updateMissionDD(mission: Mission, amount: number) {
    if (!(amount >= 0)) return;
    setSaving(true);
    setError("");
    const uid = await userId();
    if (!uid) { setSaving(false); return; }

    const required = numberValue(mission.opportunity?.direct_deposit_required);
    const existing = (mission.mission_steps || []).find((item) => item.step_type === "direct_deposit");
    let dbError: { message?: string } | null = null;

    if (existing) {
      const updatedAmount = amount;
      const target = numberValue(existing.target_amount) || required;
      const completed = target > 0 && updatedAmount >= target;
      const result = await createClient().from("mission_steps").update({
        current_amount: updatedAmount,
        target_amount: target || null,
        is_complete: completed,
        completed_at: completed ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq("id", existing.id).eq("user_id", uid);
      dbError = result.error;
    } else {
      const order = Math.max(0, ...(mission.mission_steps || []).map((item) => Number(item.step_order) || 0)) + 1;
      const completed = required > 0 && amount >= required;
      const result = await createClient().from("mission_steps").insert({
        mission_id: mission.id,
        user_id: uid,
        label: required > 0 ? `Qualifying direct deposit · ${money.format(required)} target` : "Qualifying direct deposit",
        step_type: "direct_deposit",
        step_order: order,
        target_amount: required || null,
        current_amount: amount,
        is_complete: completed,
        completed_at: completed ? new Date().toISOString() : null,
      });
      dbError = result.error;
    }

    setError(dbError?.message || "");
    setEditDD("");
    setSaving(false);
    if (!dbError) {setSavedNotice("Deposit progress saved."); router.refresh();}
  }

  async function updateMissionBalance(mission: Mission, amount: number) {
    if (!(amount >= 0)) return;
    setSaving(true);
    setError("");
    const uid = await userId();
    if (!uid) { setSaving(false); return; }

    const required = numberValue(mission.opportunity?.required_balance);
    const holdStep = (mission.mission_steps || []).find((item) => item.step_type === "hold");
    const supabase = createClient();
    const fundedAt = editFundedAt ?? mission.funded_at ?? "";
    if (fundedAt && (fundedAt > localDate() || (mission.opened_at && fundedAt < mission.opened_at))) {
      setError("Funding date must be after opening and no later than today."); setSaving(false); return;
    }
    const eventBased = mission.opportunity?.qualification_start_trigger === "funded_at";
    const deadline = eventBased && fundedAt ? addDaysIso(fundedAt, numberValue(mission.opportunity?.qualification_days)) : null;
    const payout = deadline ? addDaysIso(deadline, numberValue(mission.opportunity?.payout_days)) : null;
    const missionResult = await supabase.from("missions").update({ amount_committed: amount, funded_at: fundedAt || null,
      ...(eventBased ? { qualification_start_date: fundedAt || null, qualification_deadline: deadline, payout_due_date: payout,
        safe_close_review_date: [payout, mission.minimum_account_age_date].filter(Boolean).sort().at(-1) || null } : {}) }).eq("id", mission.id).eq("user_id", uid);
    let stepError = null;
    if (!missionResult.error && holdStep) {
      // A balance entry cannot attest that the balance was maintained for the entire hold.
      const holdEnd = deadline || mission.qualification_deadline;
      const completed = Boolean(holdStep.is_complete && holdEnd && holdEnd <= localDate() && required > 0 && amount >= required && fundedAt === (mission.funded_at || ""));
      const result = await supabase.from("mission_steps").update({
        current_amount: amount,
        target_amount: numberValue(holdStep.target_amount) || required || null,
        is_complete: completed,
        completed_at: completed ? holdStep.completed_at : null,
        updated_at: new Date().toISOString(),
      }).eq("id", holdStep.id).eq("user_id", uid);
      stepError = result.error;
    }
    setError(missionResult.error?.message || stepError?.message || "");
    setEditMissionBalance("");
    setSaving(false);
    if (!missionResult.error && !stepError) {setSavedNotice("Savings progress saved."); router.refresh();}
  }

  function rotateToSavings() {
    setSelectedAccountId(null);
    setSelectedMissionId(null);
    setAdding(false);
    const nextMove = document.getElementById("next-move");
    if (nextMove instanceof HTMLDetailsElement) nextMove.open = true;
    window.setTimeout(() => document.getElementById("savings-decision")?.scrollIntoView({ behavior: "smooth", block: "start" }), 40);
  }

  const drawerOpen = selectedAccount || selectedMission || adding;
  return (
    <>
      <section className="cash-accounts-hub" id="my-accounts">
        {savedNotice ? <p role="status" className="form-success">{savedNotice}</p> : null}
        <p className="progress-checkin"><strong>Paid today or moved money?</strong> Come back after each payday or deposit and choose Update progress. These balances are entered by you; Churning does not automatically read your bank activity.</p>
        <div className="cash-accounts-header">
          <div><small>YOUR ACCOUNTS</small><strong>{cards.length ? cards.length + " tracked" : "No accounts yet"}</strong></div>
          <button type="button" onClick={() => { setAdding(true); setError(""); }}><Plus size={14} /> Add account</button>
        </div>
        {cards.length ? <div className="cash-accounts-cards">{cards.map((card) => (
          <div className={"cash-owned-card" + (card.urgent ? " urgent" : "")} key={card.key}>
            <div className="cash-owned-top"><span><small>{card.institution}</small><strong>{card.typeLabel}</strong><em>{card.name}</em></span><b>{card.value}</b></div>
            <div className="cash-owned-badge-row">
              <button type="button" className={`cash-lifecycle-badge ${card.badgeTone}`} title={card.badgeReason}
                onClick={() => card.badgeText === "Rotate" ? rotateToSavings() : card.kind === "account" ? openAccount(card.id) : card.kind === "baseline" ? openBaselineSavings() : (setEditFundedAt(null), setEditMissionBalance(""), setSelectedMissionId(card.id))}>
                {card.badgeText}
              </button>
            </div>
            {card.progressLabel ? <div className="cash-progress-date"><strong>{card.progressLabel}</strong><small>{card.progressDetail}</small></div> : null}
            {card.progress != null ? <div className="cash-owned-progress"><span style={{ width: card.progress + "%" }} /></div> : null}
            <button type="button" className="cash-owned-update" onClick={() => card.kind === "account" ? openAccount(card.id) : card.kind === "baseline" ? openBaselineSavings() : (setEditFundedAt(null), setEditMissionBalance(""), setSelectedMissionId(card.id))}>
              <span>{card.urgent ? <ShieldAlert size={13} /> : <CheckCircle2 size={13} />}{card.subtitle}</span><em>{card.kind === "baseline" ? "Track details" : "Update progress"} <ChevronRight size={14} /></em>
            </button>
          </div>
        ))}</div> : <div className="cash-owned-empty">N/A · Add a savings or checking account, or choose a roadmap recommendation below.</div>}
      </section>

      {drawerOpen ? (
        <div className="mission-drawer-backdrop" role="presentation" onMouseDown={(event) => { if (event.currentTarget === event.target) { setAdding(false); setSelectedAccountId(null); setSelectedMissionId(null); } }}>
          <aside className="mission-drawer" role="dialog" aria-modal="true" aria-label="Account details">
            <div className="mission-drawer-head">
              <div><small>YOUR ACCOUNT</small><strong>{adding ? "Track an account" : selectedAccount ? selectedAccount.institution + " · " + selectedAccount.product_name : selectedMission?.institution + " · Tracker"}</strong></div>
              <button type="button" onClick={() => { setAdding(false); setSelectedAccountId(null); setSelectedMissionId(null); }} aria-label="Close panel"><X size={17}/></button>
            </div>
            <div className="mission-drawer-body">
              {adding ? <form className="cash-account-form" onSubmit={addAccount}>
                <p>Set this account up once. Churning remembers the bank, promo date, and product from then on.</p>
                <label>Bank offer<select value={offerId} onChange={(e) => pickOffer(e.target.value)}><option value="">My account is not listed</option>{catalog.map((item) => <option key={item.id} value={item.id}>{item.institution} — {item.product_name}</option>)}</select></label>
                {offerId ? <>
                  <div className="cash-known-offer"><strong>{institution}</strong><span>{productName}</span><small>{rate ? rate + "% promo APY" : "Offer terms loaded"}{promoEnd ? " · ends " + formatDate(promoEnd) : ""}</small></div>
                  <label>Current balance ($)<input type="number" min={0} step="0.01" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="10,000"/></label>
                  <div className="cash-account-two">
                    <label>Promo started <span className="optional-label">optional</span><input type="date" value={promoStart} onChange={(e) => onPromotionStart(e.target.value)}/></label>
                    <label>Promo ends<input type="date" value={promoEnd} onChange={(e) => setPromoEnd(e.target.value)}/><small>Auto-filled from the offer when possible. Save it once; Churning remembers it.</small></label>
                  </div>
                </> : <>
                  <label>Bank<input required maxLength={120} value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="CIT Bank"/></label>
                  <label>Account name<input required maxLength={160} value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="Savings account"/></label>
                  <label>Account type<select value={kind} onChange={(e) => setKind(e.target.value as TrackedCashAccount["account_kind"])}><option value="hysa">HYSA</option><option value="checking">Checking</option><option value="direct_deposit">Direct deposit</option><option value="savings_bonus">Savings bonus</option><option value="other">Other</option></select></label>
                  <label>Current balance ($)<input type="number" min={0} step="0.01" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0"/></label>
                  <label>Current APY (%)<input type="number" min={0} max={100} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="4.10"/></label>
                  <label>Promo end <span className="optional-label">if applicable</span><input type="date" value={promoEnd} onChange={(e) => setPromoEnd(e.target.value)}/></label>
                </>}
                <label className="cash-account-checkbox"><input type="checkbox" checked={emails} onChange={(e) => setEmails(e.target.checked)}/> Remind me before this benefit changes</label>
                {error ? <p className="cash-account-error">{error}</p> : null}
                <button type="submit" className="button primary" disabled={saving}><Save size={14}/>{saving ? "Saving…" : "Save account"}</button>
              </form> : null}
              {savedNotice ? <p role="status" className="form-success">{savedNotice}</p> : null}
              {selectedAccount ? <div className="cash-account-edit">
                {isEnded(selectedAccount) ? <div className="cash-account-ended"><ShieldAlert size={17}/><span><strong>Benefit ended {formatDate(selectedAccount.promotional_end_date)}</strong><small>Your saved promo date stays on this account. Update only the balance or APY when they change.</small></span></div> : null}
                <div className="cash-account-details compact">
                  <div><small>Balance</small><strong>{money.format(numberValue(selectedAccount.balance))}</strong></div>
                  <div><small>Current APY</small><strong>{accountRate(selectedAccount)}</strong></div>
                  <div><small>Promo end</small><strong>{formatDate(selectedAccount.promotional_end_date)}</strong></div>
                </div>
                <div className="cash-account-quick-fields">
                  <label>Balance now ($)<input type="number" min={0} step="0.01" value={editBalance} onChange={(e) => setEditBalance(e.target.value)}/></label>
                  <label>APY now (%)<input type="number" min={0} max={100} step="0.01" value={editApy} onChange={(e) => setEditApy(e.target.value)} placeholder="Rate shown by your bank"/></label>
                </div>
                <button disabled={saving || (editBalance === "" && editApy === "")} onClick={() => void updateAccount({
                  ...(editBalance !== "" ? { balance: Number(editBalance) } : {}),
                  ...(editApy !== "" && Number(editApy) !== Number(selectedAccount.confirmed_post_promo_apy ?? selectedAccount.current_apy) ? (isEnded(selectedAccount)
                    ? { confirmed_post_promo_apy: Number(editApy), current_apy: Number(editApy), apy_last_confirmed_at: new Date().toISOString() }
                    : { current_apy: Number(editApy), apy_last_confirmed_at: new Date().toISOString() }) : {}),
                })}><Save size={14}/> Save update</button>
                {isEnded(selectedAccount) ? <button type="button" className="cash-rotate-button" onClick={rotateToSavings}>Compare where this money should go next <ArrowRight size={14}/></button> : null}
                <details className="cash-account-settings"><summary>Account settings</summary>
                  <label className="cash-account-checkbox"><input type="checkbox" checked={Boolean(selectedAccount.email_reminders_enabled)} onChange={(e) => void updateAccount({ email_reminders_enabled: e.target.checked })}/> Email reminders when available</label>
                  <button className="cash-account-archive" disabled={saving} onClick={() => void updateAccount({ status: "archived" }).then(() => setSelectedAccountId(null))}>Archive this account</button>
                </details>
                {error ? <p className="cash-account-error">{error}</p> : null}
              </div> : null}
              {selectedMission ? <div className="cash-mission-wrapper">
                <div className="cash-mission-quick">
                  <strong>Quick update</strong>
                  <p>Enter the total shown by your bank right now. Churning replaces the old total so deposits are not double-counted.</p>
                  {numberValue(selectedMission.opportunity?.direct_deposit_required) > 0 ? <>
                    <div className="cash-quick-current"><small>DD progress</small><b>{money.format(numberValue((selectedMission.mission_steps || []).find((step) => step.step_type === "direct_deposit")?.current_amount))} / {money.format(numberValue(selectedMission.opportunity?.direct_deposit_required))}</b></div>
                    <label>Total qualifying DD received so far ($)<input type="number" min={0} step="0.01" value={editDD} onChange={(e) => setEditDD(e.target.value)} placeholder="1,000"/></label>
                    <button type="button" disabled={saving || editDD === ""} onClick={() => void updateMissionDD(selectedMission, Number(editDD))}><Save size={14}/> Update DD total</button>
                  </> : selectedMission.opportunity?.category === "savings_bonus" ? <>
                    <div className="cash-quick-current"><small>Tracked savings balance</small><b>{money.format(numberValue(selectedMission.amount_committed))}</b></div>
                    <label>Date the full qualifying balance arrived<input type="date" max={localDate()} value={editFundedAt ?? selectedMission.funded_at ?? ""} onChange={(e) => setEditFundedAt(e.target.value)}/><small>Use the posted deposit date, not the date you updated this website.</small></label>
                    <label>Current balance in this account ($)<input type="number" min={0} step="0.01" value={editMissionBalance} onChange={(e) => setEditMissionBalance(e.target.value)} placeholder={String(numberValue(selectedMission.amount_committed))}/></label>
                    <button type="button" disabled={saving || (editMissionBalance === "" && editFundedAt === null)} onClick={() => void updateMissionBalance(selectedMission, editMissionBalance === "" ? numberValue(selectedMission.amount_committed) : Number(editMissionBalance))}><Save size={14}/> Update balance</button>
                  </> : <small>No manual amount is needed for this tracker.</small>}
                  <label className="cash-account-checkbox"><input type="checkbox" disabled={saving} checked={selectedMission.email_reminders_enabled ?? (Boolean(profile.reminder_preference) && profile.reminder_preference !== "off")} onChange={e => void setMissionReminders(selectedMission, e.target.checked)} /> Email me about important dates</label>
                  <small>{emailReady ? "Deposit deadlines, holding periods, payout checks and account reviews." : "You can save your preference now. Email delivery is awaiting sender setup."}</small>
                  <MissionQuickActions key={selectedMission.id} mission={selectedMission} onDone={() => setSelectedMissionId(null)} />
                  {error ? <p className="cash-account-error">{error}</p> : null}
                </div>
                <RewardTracker missions={[selectedMission]}/>
              </div> : null}
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}

