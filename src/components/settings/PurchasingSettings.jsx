import { useState } from "react";

import TabGroup from "../ui/TabGroup";
import IpasOptionListEditor from "../ipas/IpasOptionListEditor";
import { Link } from "react-router";
import TransmittalFirstNumber from "../transmittals/TransmittalFirstNumber";
import NextIpasNumber from "./NextIpasNumber";
import OrderAgeingRules from "./OrderAgeingRules";
import DeliveryDeadlineSetting from "./DeliveryDeadlineSetting";
import ReferenceRates from "./ReferenceRates";
import LandedAddonDefaults from "./LandedAddonDefaults";
import RequestUnitsSettings from "./RequestUnitsSettings";
import { IPAS_OPTION_LIST, IPAS_OPTION_LISTS, IPAS_OPTION_LIST_LABELS } from "../../constants/ipas";
import { TRANSMITTAL_OPTION_LIST } from "../../constants/transmittals";
import SettingsCard from "./SettingsCard";

/** The sub-tab that points Super Admins to Settings > Approvers, where the sign-off lists now live (#1512). */
const SIGNERS_TAB = "signers";

/** The sub-tab for the IPAS number series (#600): everyone sees it, Super Admins set it. */
const NUMBERING_TAB = "numbering";

/** The sub-tab for how many days each order step may take (#262). */
const AGEING_TAB = "ageing";

/** The sub-tab for the daily Reference Rates (#317); overridable by Super Admins. */
const RATES_TAB = "rates";

/** The sub-tab for the Unit dropdown of a Purchasing Request (its Quantity section). */
const UNITS_TAB = "request-units";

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
    { value: NUMBERING_TAB, label: "IPAS number" },
    { value: UNITS_TAB, label: "Request units" },
    { value: AGEING_TAB, label: "Ageing rules" },
    { value: RATES_TAB, label: "Reference rates" },
    ...(isSuperAdmin ? [{ value: SIGNERS_TAB, label: "Sign-off lists" }] : []),
  ];
  // The sign-off lists tab only exists for Super Admins; anyone else stays on an option list.
  const showSigners = list === SIGNERS_TAB && isSuperAdmin;
  const showNumbering = list === NUMBERING_TAB;
  const showAgeing = list === AGEING_TAB;
  const showRates = list === RATES_TAB;
  const showUnits = list === UNITS_TAB;
  const optionList = list === SIGNERS_TAB || showNumbering || showAgeing || showRates || showUnits ? IPAS_OPTION_LISTS[0] : list;

  return (
    <SettingsCard
      title="IPAS lists"
      description="The lists that payments, charges, freight, documents, Item Location and Transmittals pick from. Changes apply to new rows; existing rows keep their option."
      data-testid="purchasing-settings"
    >
      <div className="space-y-4 p-5">
        <TabGroup variant="pill" size="sm" activeTab={showSigners ? SIGNERS_TAB : showNumbering ? NUMBERING_TAB : showAgeing ? AGEING_TAB : showRates ? RATES_TAB : showUnits ? UNITS_TAB : optionList} onChange={setList} tabs={tabs} />
        {showUnits ? (
          <RequestUnitsSettings />
        ) : showRates ? (
          <>
            <ReferenceRates isSuperAdmin={isSuperAdmin} />
            <LandedAddonDefaults />
          </>
        ) : showNumbering ? (
          <>
            <NextIpasNumber isSuperAdmin={isSuperAdmin} />
            {isSuperAdmin && <TransmittalFirstNumber />}
          </>
        ) : showAgeing ? (
          <>
            <OrderAgeingRules />
            <DeliveryDeadlineSetting />
          </>
        ) : showSigners ? (
          <p className="text-sm text-muted-foreground" data-testid="signoff-lists-moved">
            The sign-off lists moved to{" "}
            <Link to="/settings?tab=approvers" className="font-medium text-foreground underline underline-offset-2">
              Settings &gt; Approvers
            </Link>
            .
          </p>
        ) : (
          <IpasOptionListEditor key={optionList} list={optionList} isSuperAdmin={isSuperAdmin} />
        )}
      </div>
    </SettingsCard>
  );
}
