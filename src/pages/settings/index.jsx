import { Bell, Moon, Sun, LogOut, HelpCircle, Sparkles, ArrowRight, BookOpen } from "lucide-react";
import { useState, useEffect } from "react";
import { Link, useSearchParams } from "react-router";
import { useCanManageMarkup } from "../../components/costing/useCostingMatrix";
import FAQModal from "./_components/FAQModal";
import ChangelogModal from "../../components/ChangelogModal";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useRecordParam } from "@/hooks/useRecordParam";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import TabGroup from "@/components/ui/TabGroup";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../hooks/useTheme";
import { canReadIpas, getPermissionContext } from "../../utils/permissions";
import { canEditFAQ } from "../../utils/faqAccess";

import toast from "react-hot-toast";
import PageShell from "../../components/ui/PageShell";
import DesktopNotice from "@/components/ui/DesktopNotice";
import { formatBuildFingerprint } from "@/utils/buildFingerprint";
import LeaveCategoriesConfig from "../../components/hr/LeaveCategoriesConfig";
import MealBreakConfig from "../../components/hr/MealBreakConfig";
import VenueManager from "../../components/settings/VenueManager";
import ActivitySettings from "../../components/settings/ActivitySettings";
import FacilityAreaManager from "../../components/settings/FacilityAreaManager";
import OfficeMapUpload from "../../components/settings/OfficeMapUpload";
import DayShiftConfig from "../../components/settings/DayShiftConfig";
import HolidaySettings from "../../components/settings/HolidaySettings";
import LeadSourceManager from "../../components/settings/LeadSourceManager";
import EmployeeGroupManager from "../../components/settings/EmployeeGroupManager";
import BetaTagSettings from "../../components/settings/BetaTagSettings";
import YearlyRecordSettings from "../../components/settings/YearlyRecordSettings";
import BetaTag, { BETA_HOVER_PLAIN } from "@/components/ui/BetaTag";
import PurchasingSettings from "../../components/settings/PurchasingSettings";
import ApproversSettings from "../../components/settings/approvers/ApproversSettings";
import AccessSettings from "../../components/settings/access/AccessSettings";
import CostingMatrixSettings from "../../components/costing/settings/CostingMatrixSettings";
import SystemUpdateBanner from "../../components/SystemUpdateBanner";
import SystemUpdateManager from "../../components/SystemUpdateManager";
import { isPushSupported, isPushEnabled, enablePushNotifications, disablePushNotifications } from "../../utils/pushNotifications";
import SettingsCard from "../../components/settings/SettingsCard";

const appSemver = __APP_SEMVER__;
const buildFingerprint = formatBuildFingerprint(__APP_VERSION__, __BUILD_TIME__);

function SettingToggle({ label, description, icon: Icon, checked, onToggle, isPending }) {
  return (
    <div className="p-4 sm:p-5 flex items-center justify-between gap-3 sm:gap-4 hover:bg-muted/30 transition-colors group">
      <div className="flex min-w-0 items-center gap-3 sm:gap-4">
        <div className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center transition-colors ${checked ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
          <Icon size={18} />
        </div>
        <div>
          <p className="font-bold text-foreground text-sm">{label}</p>
          <p className="text-xs text-muted-foreground mt-0.5 max-w-xl leading-relaxed">{description}</p>
        </div>
      </div>
      <Switch checked={!!checked} onCheckedChange={() => onToggle?.()} disabled={isPending} aria-label={label} />
    </div>
  );
}

function GeneralPanel() {
  const { logout, user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [showChangelog, setShowChangelog] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const canEditFAQContent = canEditFAQ(user);

  useEffect(() => {
    isPushEnabled().then(setPushEnabled);
  }, []);

  const togglePush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      if (pushEnabled) {
        await disablePushNotifications(user.id);
        setPushEnabled(false);
      } else {
        const granted = await enablePushNotifications(user.id);
        if (granted) {
          setPushEnabled(true);
        } else {
          toast.error("Desktop notifications were not enabled.");
        }
      }
    } catch (err) {
      toast.error(err.message || "Could not update desktop notifications.");
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <>
      <ChangelogModal manualOpen={showChangelog} onManualClose={() => setShowChangelog(false)} />

      {/* PREFERENCES SECTION */}
      <SettingsCard title="App preferences" className="overflow-hidden">
        <div className="divide-y divide-border">
          {/* Theme Toggle */}
          <div className="p-4 sm:p-5 flex items-center justify-between gap-3 sm:gap-4 hover:bg-muted/30 transition-colors">
            <div className="flex min-w-0 items-center gap-3 sm:gap-4">
              <div className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${theme === "dark" ? "bg-primary/10 text-primary" : "bg-mauve-4 text-mauve-10"}`}>
                {theme === "dark" ? <Moon size={18} /> : <Sun size={18} />}
              </div>
              <div>
                <p className="font-bold text-foreground text-sm">Theme Mode</p>
                <p className="text-xs text-muted-foreground mt-0.5">Toggle between light and dark themes.</p>
              </div>
            </div>
            <Switch checked={theme === "dark"} onCheckedChange={toggleTheme} aria-label="Theme mode" />
          </div>

          {/* Desktop push notifications — #166/#167 */}
          {isPushSupported() && (
            <SettingToggle
              label="Desktop Notifications"
              description="Get notified on this device when someone mentions you, assigns you a task, decides on your request, or needs your approval — even with the portal closed."
              icon={Bell}
              checked={pushEnabled}
              onToggle={togglePush}
              isPending={pushBusy}
            />
          )}

          {/* What's New row */}
          <Button
            type="button"
            variant="ghost"
            className="h-auto w-full justify-between gap-3 sm:gap-4 rounded-none p-4 sm:p-5 text-left font-normal whitespace-normal hover:bg-muted/30 group"
            onClick={() => setShowChangelog(true)}
          >
            <div className="flex min-w-0 items-center gap-3 sm:gap-4">
              <div className="w-9 h-9 shrink-0 rounded-xl bg-muted flex items-center justify-center text-muted-foreground group-hover:text-foreground transition-colors">
                <Sparkles size={18} className="size-[18px]" />
              </div>
              <div>
                <p className="font-bold text-foreground text-sm">What's New</p>
                <p className="text-xs text-muted-foreground mt-0.5">View the latest updates and release notes.</p>
              </div>
            </div>
            <div className="flex items-center gap-2 pr-2">
              <span className="text-xs font-semibold text-muted-foreground">v{appSemver}</span>
              <span className="text-muted-foreground group-hover:text-foreground transition-colors">
                <ArrowRight size={16} />
              </span>
            </div>
          </Button>
        </div>
      </SettingsCard>

      {/* CONTENT SECTION — #177: FAQ editing was reachable only through a
          button buried in the Help modal and its route had no guard of
          its own; gated by the same predicate that button already used. */}
      {canEditFAQContent && (
        <SettingsCard title="Content" className="overflow-hidden">
          <Link
            to="/settings/FAQEditor"
            className="p-4 sm:p-5 flex items-center justify-between gap-3 sm:gap-4 hover:bg-muted/30 transition-colors cursor-pointer group outline-none focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
          >
            <div className="flex min-w-0 items-center gap-3 sm:gap-4">
              <div className="w-9 h-9 shrink-0 rounded-xl bg-muted flex items-center justify-center text-muted-foreground group-hover:text-foreground transition-colors">
                <BookOpen size={18} />
              </div>
              <div>
                <p className="font-bold text-foreground text-sm">FAQ Editor</p>
                <p className="text-xs text-muted-foreground mt-0.5">Edit the Help &amp; FAQ content shown to every role.</p>
              </div>
            </div>
            <ArrowRight size={16} className="text-muted-foreground group-hover:text-foreground transition-colors" />
          </Link>
        </SettingsCard>
      )}

      {/* DANGER ZONE SECTION */}
      <SettingsCard title="Account actions">
        <div className="p-4 sm:p-5">
          <p className="text-sm text-muted-foreground mb-5 leading-relaxed">
            Signing out will clear your current session. You will need to
            re-authenticate with your T3CKGROUP Google account to access the
            portal again.
          </p>
          <Button
            variant="outline"
            onClick={logout}
            className="h-auto gap-2 rounded-xl bg-card px-6 py-2.5 font-bold text-destructive shadow-sm border-destructive/30 hover:border-destructive hover:bg-destructive hover:text-mauve-1"
          >
            <LogOut size={18} />
            Sign out
          </Button>
        </div>
      </SettingsCard>

      {/* Build fingerprint — for support conversations, not the reader */}
      <div className="flex items-center justify-center">
        <span className="text-label text-muted-foreground/40">{buildFingerprint}</span>
      </div>
    </>
  );
}

function HrPanel() {
  const { user } = useAuth();
  const { isSuperAdmin } = getPermissionContext(user);
  return (
    <>
      <LeaveCategoriesConfig />
      <MealBreakConfig />
      {isSuperAdmin && <DayShiftConfig />}
      <HolidaySettings />
    </>
  );
}

function FacilitiesPanel() {
  const { user } = useAuth();
  const { isSuperAdmin } = getPermissionContext(user);
  return (
    <>
      <FacilityAreaManager />
      {isSuperAdmin && <OfficeMapUpload />}
    </>
  );
}

function SalesPanel() {
  return (
    <>
      <LeadSourceManager />
      <Link
        to="/sors/commission?tab=formula"
        className="bg-card border border-border rounded-xl shadow-sm p-5 flex items-center justify-between hover:bg-muted/30 transition-colors group outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <div>
          <p className="font-bold text-foreground text-sm">Commission Pool</p>
          <p className="text-xs text-muted-foreground mt-0.5">Rates and department allocations.</p>
        </div>
        <ArrowRight size={16} className="text-muted-foreground group-hover:text-foreground transition-colors" />
      </Link>
    </>
  );
}

/**
 * Purchasing (IPAS) lists: Purchasing access and Super Admins edit the option
 * lists; the sign-off lists are Super Admins only (#241). Replaces the old
 * /purchasing/ipas/settings page, which now redirects here.
 */
function PurchasingPanel() {
  const { user } = useAuth();
  const context = getPermissionContext(user);
  // #1258: other IPAS readers see the Compliance kinds list, read-only, and nothing else of Purchasing.
  const readOnly = !context.isSuperAdmin && !context.hasPurchasingFlow;
  return (
    <div className="space-y-3">
      {/* #946: purchasing settings ship as Beta. */}
      <BetaTag />
      <PurchasingSettings isSuperAdmin={context.isSuperAdmin} readOnly={readOnly} />
    </div>
  );
}

/**
 * The Costing Matrix tab: the markup presets (#269), the rates and the Final Acquire list (#270). Super Admins see
 * all three; Purchasing access and the Final Acquire list see the presets; Finance access sees the Rates and nothing else.
 */
function CostingMatrixPanel() {
  const { user } = useAuth();
  const { isSuperAdmin, hasFinanceFlow, hasPurchasingFlow } = getPermissionContext(user);
  // Already asked by the page for anyone who needs it; the answer is cached.
  const { data: managesMarkup = false } = useCanManageMarkup({ enabled: !isSuperAdmin && !hasPurchasingFlow });
  return <CostingMatrixSettings isSuperAdmin={isSuperAdmin} hasFinanceAccess={hasFinanceFlow} hasPurchasingAccess={hasPurchasingFlow} managesMarkup={managesMarkup} />;
}

function AnnouncementsPanel() {
  return (
    <SettingsCard title="System announcements">
      <SystemUpdateBanner className="px-5 pt-5" />
      <SystemUpdateManager />
    </SettingsCard>
  );
}

/** The headings the Settings side list groups its sections under, in order. */
const TAB_GROUPS = ["Personal", "People and schedule", "Sales and purchasing", "System"];

/** From a laptop up the sections sit in a grouped list beside the page instead of one long tab strip. */
const LAPTOP_UP_QUERY = "(min-width: 1024px)";

/** Each tab and the one panel it mounts. General comes first and is the fallback. `beta` puts the Beta tag on it. */
const TAB_DEFS = [
  { value: "general", group: "Personal", label: "General", isPermitted: () => true, Panel: GeneralPanel },
  { value: "hr", group: "People and schedule", label: "HR & Schedule", isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr, Panel: HrPanel },
  { value: "venues", group: "People and schedule", label: "Venues", isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr, Panel: VenueManager },
  { value: "facilities", group: "People and schedule", label: "Facilities", isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr, Panel: FacilitiesPanel },
  { value: "activities", group: "People and schedule", label: "Activities", isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr, Panel: ActivitySettings },
  { value: "sales", group: "Sales and purchasing", label: "Sales Configuration", isPermitted: (ctx) => ctx.isSuperAdmin, Panel: SalesPanel },
  { value: "purchasing", group: "Sales and purchasing", label: "Purchasing", isPermitted: (ctx) => canReadIpas(ctx), Panel: PurchasingPanel },
  { value: "costing", group: "Sales and purchasing", label: "S0 Evaluation", isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasFinanceFlow || ctx.hasPurchasingFlow || ctx.managesCostingMarkup, Panel: CostingMatrixPanel },
  { value: "approvers", group: "People and schedule", label: "Approvers", isPermitted: (ctx) => ctx.isSuperAdmin, Panel: ApproversSettings },
  { value: "access", group: "People and schedule", label: "Access", beta: true, isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr, Panel: AccessSettings },
  { value: "groups", group: "People and schedule", label: "Employee Groups", isPermitted: (ctx) => ctx.isSuperAdmin, Panel: EmployeeGroupManager },
  { value: "beta", group: "System", label: "Beta tags", isPermitted: (ctx) => ctx.isSuperAdmin, Panel: BetaTagSettings },
  { value: "yearly-record", group: "System", label: "Yearly record", beta: true, isPermitted: (ctx) => ctx.isSuperAdmin, Panel: YearlyRecordSettings },
  { value: "announcements", group: "System", label: "System Announcements", isPermitted: (ctx) => ctx.isSuperAdmin, Panel: AnnouncementsPanel },
];

/** The grouped list of Settings sections beside the page, from a laptop up. */
function SettingsNav({ tabs, activeTab, onChange }) {
  return (
    <nav aria-label="Settings sections" className="sticky top-4 space-y-5">
      {TAB_GROUPS.map((group) => {
        const items = tabs.filter((t) => t.group === group);
        if (items.length === 0) return null;
        return (
          <div key={group}>
            <p className="px-3 pb-1.5 text-xs font-medium text-muted-foreground">{group}</p>
            <ul className="space-y-0.5">
              {items.map(({ value, label, beta }) => {
                const active = value === activeTab;
                return (
                  <li key={value}>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-current={active ? "page" : undefined}
                      onClick={() => onChange(value)}
                      className={`h-8 w-full justify-start rounded-lg px-3 text-sm ${active ? "bg-muted font-semibold text-foreground hover:bg-muted" : "font-normal text-muted-foreground hover:text-foreground"}`}
                    >
                      {label}
                      {beta && <BetaTag hover={BETA_HOVER_PLAIN} className="ml-auto" />}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

export default function SettingsPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  // Help & FAQ is `?help=1`, so a refresh reopens it.
  const { recordId: helpParam, open: openHelp, close: closeHelp } = useRecordParam("help");
  const showFAQ = helpParam === "1";
  const setShowFAQ = (on) => (on ? openHelp("1") : closeHelp());

  // The Final Acquire list edits the Costing Matrix's markup presets, so it gets the Costing Matrix tab too (#269).
  // Only asked of someone who has neither Purchasing access nor Super Admin.
  const basePermissions = getPermissionContext(user);
  const askingMarkupAccess = Boolean(user) && !basePermissions.isSuperAdmin && !basePermissions.hasPurchasingFlow;
  const { data: managesCostingMarkup = false, isLoading: checkingMarkupAccess } = useCanManageMarkup({ enabled: askingMarkupAccess });
  const permissionContext = { ...basePermissions, managesCostingMarkup };
  const visibleTabs = TAB_DEFS.filter((t) => t.isPermitted(permissionContext));
  const requestedTab = searchParams.get("tab");
  const requested = visibleTabs.find((t) => t.value === requestedTab);
  const { value: activeTab, Panel: ActivePanel } = requested ?? TAB_DEFS[0];
  const laptopUp = useMediaQuery(LAPTOP_UP_QUERY);
  const chooseTab = (value) =>
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.set("tab", value); return next; }, { replace: true });

  useEffect(() => {
    // A link to the Costing Matrix tab waits for the answer about the Final Acquire list before it is called forbidden.
    const waiting = requestedTab === "costing" && askingMarkupAccess && checkingMarkupAccess;
    if (requestedTab && !requested && !waiting) {
      setSearchParams({ tab: TAB_DEFS[0].value }, { replace: true });
    }
  }, [requestedTab, requested, setSearchParams, askingMarkupAccess, checkingMarkupAccess]);

  return (
    <PageShell
      frame={laptopUp ? "centred" : "narrow"}
      title="Settings"
      description="Configure your portal experience."
      action={
        <Button id="open-faq-btn" variant="outline" onClick={() => setShowFAQ(true)}>
          <HelpCircle size={15} />
          Help & FAQ
        </Button>
      }
      tabs={
        !laptopUp && (
          <TabGroup
            variant="underline"
            size="md"
            tabs={visibleTabs.map(({ value, label, beta }) => ({ value, label, beta }))}
            activeTab={activeTab}
            onChange={chooseTab}
          />
        )
      }
    >
      <FAQModal isOpen={showFAQ} onClose={() => setShowFAQ(false)} />

      {/* Only the active panel is mounted, so an inactive tab issues no queries. */}
      <div className={laptopUp ? "grid grid-cols-[13rem_minmax(0,56rem)] items-start gap-8" : undefined}>
        {laptopUp && <SettingsNav tabs={visibleTabs} activeTab={activeTab} onChange={chooseTab} />}
        <div className="min-w-0 space-y-6">
          {activeTab === "hr" && <DesktopNotice />}
          <ActivePanel />
          {/* FAQ floating hint, centred under the panel rather than the whole page */}
          <div className="mt-8 flex items-center justify-center">
            <Button
              variant="link"
              onClick={() => setShowFAQ(true)}
              className="h-auto gap-1.5 p-0 max-md:min-h-10 text-xs font-normal text-muted-foreground/60 hover:text-muted-foreground hover:no-underline"
            >
              <HelpCircle size={12} />
              Have questions? View the Help & FAQ
            </Button>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
