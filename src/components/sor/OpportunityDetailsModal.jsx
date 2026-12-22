import SorModal from "./modal/SorModal";

/**
 * Thin wrapper kept at this path so every existing call site (the register,
 * GlobalDetailManager, the Board) is unchanged — the real modal is `SorModal`
 * (#298), split into a header, one component per tab, and a chat column.
 */
export default function OpportunityDetailsModal({
  isOpen,
  isLoading,
  onClose,
  opportunity,
  opportunityId,
  accessLevel,
  lockedSummary,
  siblingIds,
  onNavigate,
  initialView,
  onViewChange,
}) {
  return (
    <SorModal
      isOpen={isOpen}
      isLoading={isLoading}
      onClose={onClose}
      opportunity={opportunity}
      opportunityId={opportunityId}
      accessLevel={accessLevel}
      lockedSummary={lockedSummary}
      siblingIds={siblingIds}
      onNavigate={onNavigate}
      initialView={initialView}
      onViewChange={onViewChange}
    />
  );
}
