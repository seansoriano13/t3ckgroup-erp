import { GitBranch } from "lucide-react";
import { FilterSelect } from "../ui/FilterDropdown";
import { NO_SALE_TYPE } from "../../constants/sor";

/**
 * The register's Sale Type filter: All SORs, every Sale Type (archived ones
 * included, so an SOR registered against one stays findable), and the legacy
 * SORs that have no Sale Type at all.
 */
export default function SaleTypeFilter({ saleTypes, value, onChange, className }) {
  const options = [
    { value: "ALL", label: "All SORs" },
    ...saleTypes.map((t) => ({ value: t.id, label: t.archived_at ? `${t.name} (archived)` : t.name })),
    { value: NO_SALE_TYPE, label: "No Sale Type (legacy)" },
  ];

  return <FilterSelect icon={GitBranch} label="All SORs" options={options} value={value} onChange={onChange} className={className} />;
}
