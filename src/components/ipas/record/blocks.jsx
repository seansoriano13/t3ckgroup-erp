// The record's section bodies, one per section key, built from the page's
// state. Each is the existing section component, unchanged; the drawer frames
// it (see sectionChrome.js). `ctx` is what the page hands the record:
// { ipas, refreshing, can, rights, busy, on }.

import IpasAccountCheck from "@/components/ipas/IpasAccountCheck";
import { IpasBankDetails } from "@/components/ipas/IpasBankDetails";
import { IpasDocuments } from "@/components/ipas/IpasDocuments";
import { IpasFilingSection } from "@/components/ipas/IpasFiling";
import { IpasLogisticsSection } from "@/components/ipas/IpasLogistics";
import IpasPaperChecks from "@/components/ipas/IpasPaperChecks";
import { IpasCostingSection } from "@/components/ipas/IpasMoneySections";
import {
  IpasHeaderSection,
  IpasHistorySection,
  IpasPurchasingSection,
  IpasSalesSection,
  IpasStatusSection,
} from "@/components/ipas/IpasSections";

import PaidSummary from "./PaidSummary";
import PaymentQueue from "./PaymentQueue";
import SignoffList from "./SignoffList";
import { complianceFor } from "@/utils/ipasCompliance";

export function buildBlocks(ctx) {
  const { ipas, can, on, rights } = ctx;

  const documents = (
    <IpasDocuments
      ipas={ipas}
      compliance={complianceFor(ctx)}
      canChange={can.change}
      canTickFinance={can.tickFinance}
      onTick={on.tickDocument}
      onAttach={on.attach}
      onRemoveAttachment={on.removeAttachment}
      onRemove={on.removeDocument}
    />
  );

  const purchasing = (
    <IpasPurchasingSection ipas={ipas} refreshing={ctx.refreshing} canChange={can.change} onEditHeader={on.editHeader} />
  );
  const costing = (
    <IpasCostingSection
      ipas={ipas}
      canChange={can.change}
      onSetSplit={on.setSplit}
      canSetMarkup={can.markup}
      onSetMarkup={on.setMarkup}
    />
  );
  const sales = (
    <IpasSalesSection ipas={ipas} canChange={can.change} onEditOverride={on.editOverride} onResetOverride={on.resetOverride} />
  );
  const logistics = (
    <IpasLogisticsSection
      ipas={ipas}
      canChange={can.pickLocation ?? can.change}
      onPick={on.pickLocation}
    />
  );
  const status = (
    <IpasStatusSection
      ipas={ipas}
      canChange={can.change}
      onStamp={on.stamp}
      onClearStamp={on.clearStamp}
    />
  );

  return {
    filing: <IpasFilingSection ipas={ipas} rights={rights[7]} canSendBack={rights.sendBack7} />,
    // 1 · Order: what we bought, from whom, for which SOR.
    order: (
      <div className="space-y-6">
        {purchasing}
        {sales}
        <IpasHeaderSection ipas={ipas} canChange={can.change} onEditOverride={on.editOverride} onResetOverride={on.resetOverride} onEditHeader={on.editHeader} />
      </div>
    ),
    // 2 · Payments: what is still to pay, for the product and for charges, and to which account (ADR 0063).
    payments: (
      <div className="space-y-6">
        <IpasAccountCheck ipas={ipas} />
        <PaymentQueue ipas={ipas} canRecord={can.record} on={on} />
        <IpasBankDetails ipas={ipas} canChange={can.change} onEdit={on.editBank} />
      </div>
    ),
    // 3 · Costs: everything already paid, and the Landed Cost it makes.
    costs: (
      <div className="space-y-6">
        <PaidSummary ipas={ipas} canRecord={can.record} on={on} />
        {costing}
      </div>
    ),
    // 4 · Delivery: where the goods are.
    delivery: (
      <div className="space-y-6">
        {logistics}
        {status}
      </div>
    ),
    // 5 · Documents: every file, in one list, and the supplier's check of their papers.
    documents: (
      <div className="space-y-6">
        {documents}
        <IpasPaperChecks ipas={ipas} canChange={can.change} />
      </div>
    ),
    // 6 · Sign-offs: who signed the final IPAS.
    signoffs: (
      <SignoffList
        ctx={ctx}
        steps={[
          // Logistics is the first sign-off; it is a "get it ready" step on the rail and gates "Send for signing".
          ...(ctx.journey?.ready ?? []).filter((step) => step.key === "logistics"),
          ...(ctx.journey?.sign ?? []),
        ]}
      />
    ),
    history: <IpasHistorySection events={ipas.events} ipas={ipas} />,
  };
}
