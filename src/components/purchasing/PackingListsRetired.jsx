import { Link } from "react-router";
import { PackageOpen } from "lucide-react";

import EmptyState from "../ui/EmptyState";

/**
 * What an old Packing List link, bookmark or notification shows (#1539, spec #1534). The Warehouse-made
 * Packing List is retired; the supplier's Packing List now goes on the Transmittal.
 */
export default function PackingListsRetired() {
  return (
    <EmptyState
      icon={PackageOpen}
      title="Packing Lists are no longer used"
      description="The supplier's packing list now goes on the Transmittal."
      action={
        <Link to="/purchasing/transmittals" className="text-sm font-semibold underline">
          Go to Transmittals
        </Link>
      }
    />
  );
}
