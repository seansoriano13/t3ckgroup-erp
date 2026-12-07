import MarkupPresetsSection from "./MarkupPresetsSection";
import RatesSection from "./RatesSection";
import CostGuideSection from "./CostGuideSection";
import { Link } from "react-router";

/**
 * The Costing Matrix tab of Settings (#269, #270, spec #266). It is only a list of standalone sections,
 * each one a component that loads and saves its own data and says who sees it, so a ticket adds its
 * section as one entry below without touching the others:
 *
 *   Markup presets      Super Admins, Purchasing access (told they are not theirs to edit) and the
 *                       Final Acquire list (#269)
 *   Rates               Finance access and Super Admins (#270); Finance access alone sees only this
 *   Lists moved         a pointer to Settings > Approvers (#1512), where the Decider, Evaluation and Markup lists live
 *   Cost guide          Super Admins (#723): each cost category's low and high % of the Final Offer
 *
 * The Settings page offers the tab to anyone who sees at least one section; the database refuses the
 * write of everyone it is not meant for. `managesMarkup` is the Final Acquire list's membership, asked of
 * the database by the page.
 */
const SECTIONS = [
  {
    key: "markup-presets",
    show: ({ isSuperAdmin, hasPurchasingAccess, managesMarkup }) => isSuperAdmin || hasPurchasingAccess || managesMarkup,
    render: () => <MarkupPresetsSection />,
  },
  {
    key: "rates",
    show: ({ isSuperAdmin, hasFinanceAccess }) => isSuperAdmin || hasFinanceAccess,
    render: () => <RatesSection canEdit />,
  },
  {
    key: "lists-moved",
    show: ({ isSuperAdmin }) => isSuperAdmin,
    render: () => (
      <p className="text-sm text-muted-foreground" data-testid="costing-lists-moved">
        The Decider, Evaluation and Markup lists moved to{" "}
        <Link to="/settings?tab=approvers" className="font-medium text-foreground underline underline-offset-2">
          Settings &gt; Approvers
        </Link>
        .
      </p>
    ),
  },
  {
    key: "cost-guide",
    show: ({ isSuperAdmin }) => isSuperAdmin,
    render: () => <CostGuideSection />,
  },
];

export default function CostingMatrixSettings({ isSuperAdmin = false, hasFinanceAccess = false, hasPurchasingAccess = false, managesMarkup = false }) {
  const access = { isSuperAdmin, hasFinanceAccess, hasPurchasingAccess, managesMarkup };
  return (
    <div className="space-y-8" data-testid="costing-matrix-settings">
      <div>
        <h2 className="text-sm font-semibold text-foreground">S0 Evaluation</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">The markup presets, the rates behind the summary, the people who decide bids, and how the evaluation of specification is run.</p>
      </div>
      {SECTIONS.filter((section) => section.show(access)).map(({ key, render }) => (
        <div key={key}>{render()}</div>
      ))}
    </div>
  );
}
