import { useState } from "react";

import TabGroup from "../ui/TabGroup";
import IpasOptionListEditor from "../ipas/IpasOptionListEditor";
import { Link } from "react-router";
import TransmittalFirstNumber from "../transmittals/TransmittalFirstNumber";
import TransmittalBlindCount from "../transmittals/TransmittalBlindCount";
import NextIpasNumber from "./NextIpasNumber";
import OrderAgeingRules from "./OrderAgeingRules";
import DeliveryDeadlineSetting from "./DeliveryDeadlineSetting";
import ReferenceRates from "./ReferenceRates";
import LandedAddonDefaults from "./LandedAddonDefaults";
import RequestUnitsSettings from "./RequestUnitsSettings";
import RequestTypesSettings from "./RequestTypesSettings";
import AccreditationDocumentsSettings from "./AccreditationDocumentsSettings";
import AccreditationAccessSettings from "./AccreditationAccessSettings";
import { IPAS_OPTION_LIST, IPAS_OPTION_LISTS, IPAS_OPTION_LIST_LABELS } from "../../constants/ipas";
import { TRANSMITTAL_OPTION_LIST } from "../../constants/transmittals";
import SettingsCard from "./SettingsCard";

/** The Transmittal option lists (#252), edited beside the IPAS ones. */
const TRANSMITTAL_LISTS = [TRANSMITTAL_OPTION_LIST.PRODUCT, TRANSMITTAL_OPTION_LIST.REFERENCE];

/**
 * The Purchasing section of Settings (issue #244, #247; spec #241): the IPAS
 * option lists the business edits (payment methods, charge kinds, freight
 * services, document kinds, item locations), each starting from the sheet's
 * values, and, for Super Admins, the sign-off lists. Purchasing access and
 * Super Admins add, rename, reorder and deactivate options; they are never
 * deleted, and a deactivated one stays on the rows that used it. The Settings
 * page offers this tab to Purchasing access and Super Admins, and the
 * database refuses everyone else's write.
 *
 * `readOnly` (#1258) is the view for the other people who read the IPAS (Finance, Logistics, sign-off
 * lists): the Compliance kinds list alone, read-only, so they can see what the Compliance Requirement
 * picker offers. Every other list and setting stays out of their sight.
 */
export default function PurchasingSettings({ isSuperAdmin = false, readOnly = false }) {
  const [list, setList] = useState(IPAS_OPTION_LISTS[0]);
  if (readOnly) {
    return (
      <SettingsCard
        title={IPAS_OPTION_LIST_LABELS[IPAS_OPTION_LIST.COMPLIANCE_KIND]}
        description="The kinds an order can be asked to comply with, in the order the Your move picker offers them."
        data-testid="purchasing-settings"
      >
        <div className="p-5">
          <IpasOptionListEditor list={IPAS_OPTION_LIST.COMPLIANCE_KIND} readOnly />
        </div>
      </SettingsCard>
    );
  }
  const tabs = [
    ...IPAS_OPTION_LISTS.map((value) => ({ value, label: IPAS_OPTION_LIST_LABELS[value] })),
    ...TRANSMITTAL_LISTS.map((value) => ({ value, label: IPAS_OPTION_LIST_LABELS[value] })),
  ];

  // Each setting is its own card, so the pill strip holds only the option lists it switches between.
  return (
    <div className="space-y-6" data-testid="purchasing-settings">
      <SettingsCard
        data-testid="ipas-lists"
        title="IPAS lists"
        description="The lists that payments, charges, freight, documents, Item Location and Transmittals pick from. Changes apply to new rows; existing rows keep their option."
      >
        <div className="space-y-4 p-4 sm:p-5">
          <TabGroup variant="pill" size="sm" activeTab={list} onChange={setList} tabs={tabs} />
          <IpasOptionListEditor key={list} list={list} isSuperAdmin={isSuperAdmin} />
        </div>
      </SettingsCard>

      <SettingsCard
        data-testid="accreditation-documents"
        title="Accreditation Documents"
        description="The papers a supplier is asked to send, by group, and what each kind of applicant must send."
      >
        <div className="p-4 sm:p-5">
          <AccreditationDocumentsSettings isSuperAdmin={isSuperAdmin} />
        </div>
      </SettingsCard>

      {isSuperAdmin && (
        <SettingsCard
          data-testid="accreditation-access"
          title="Accreditation group access"
          description="Who opens each group of papers, and who reviews it. Super Admins always can."
        >
          <div className="p-4 sm:p-5">
            <AccreditationAccessSettings />
          </div>
        </SettingsCard>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <NextIpasNumber isSuperAdmin={isSuperAdmin} />
        {isSuperAdmin && <TransmittalFirstNumber />}
        {isSuperAdmin && <TransmittalBlindCount />}
      </div>

      <section className="rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5">
        <RequestTypesSettings />
      </section>

      <section className="rounded-xl border border-border bg-card p-4 shadow-sm sm:p-5">
        <RequestUnitsSettings />
      </section>

      {/* These two sections draw a rule above themselves; the card's edge replaces the first. */}
      <section className="space-y-6 rounded-xl border border-border bg-card p-5 shadow-sm [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
        <OrderAgeingRules />
        <DeliveryDeadlineSetting />
      </section>

      <SettingsCard title="Reference rates">
        <div className="space-y-6 p-5">
          <ReferenceRates isSuperAdmin={isSuperAdmin} />
          <LandedAddonDefaults />
        </div>
      </SettingsCard>

      {isSuperAdmin && (
        <p className="text-sm text-muted-foreground" data-testid="signoff-lists-moved">
          The sign-off lists moved to{" "}
          <Link to="/settings?tab=approvers" className="font-medium text-foreground underline underline-offset-2">
            Settings &gt; Approvers
          </Link>
          .
        </p>
      )}
    </div>
  );
}
