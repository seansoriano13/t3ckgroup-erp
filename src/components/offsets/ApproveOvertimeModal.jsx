import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import toast from 'react-hot-toast';
import { X, CheckCircle2 } from 'lucide-react';
import { Button } from '../ui/button';
import { offsetService } from '../../services/offsetService';
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";
import { longOvertimeHoursWarning } from "../../utils/approvalItems.js";
import WarningLine from "../ui/WarningLine.jsx";

/**
 * HR approves an overtime request, editing the hours actually rendered
 * before they're credited — the paper process routinely overrides the
 * requested figure, and the system previously had no way to. HR decides the
 * figure, so it may be more or less than was requested.
 */
export default function ApproveOvertimeModal({ isOpen, onClose, request, status, hrId, onSuccess }) {
  const [approvedHours, setApprovedHours] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen && request) setApprovedHours(String(request.hours));
  }, [isOpen, request]);

  if (!isOpen || !request) return null;

  const warning = longOvertimeHoursWarning(request.hours);
  const isOffset = status === 'APPROVED_OFFSET';
  const parsedHours = parseFloat(approvedHours);
  const isValid = Number.isFinite(parsedHours) && parsedHours > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isValid) {
      toast.error('Enter a valid number of hours greater than zero.');
      return;
    }

    setSubmitting(true);
    try {
      await offsetService.handleOvertimeDecision({
        requestId: request.id,
        status,
        approvedHours: parsedHours,
        hrId,
      });
      toast.success(isOffset ? 'Overtime approved as offset.' : 'Overtime approved as paid.');
      onSuccess?.();
      onClose();
    } catch (err) {
      toast.error(err.message || 'Failed to approve overtime request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="max-w-sm sm:max-w-sm flex flex-col overflow-hidden p-0 gap-0">
        <div className="px-6 py-4 border-b border-border flex items-center justify-between bg-muted/30 shrink-0">
          <h2 className="text-sm font-black text-foreground tracking-wide uppercase">
            {isOffset ? 'Approve as Offset' : 'Approve as Paid OT'}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            className="h-auto w-auto text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-muted transition-colors cursor-pointer"
          >
            <X size={18} strokeWidth={2.5} />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="min-h-0 flex-1 overflow-y-auto p-6 space-y-4">
          <p className="text-xs font-semibold text-muted-foreground">
            {request.employee?.name || 'This employee'} requested {request.hours} hrs on{' '}
            {new Date(request.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.
          </p>
          <WarningLine>{warning}</WarningLine>

          <div>
            <FieldBox label="Approved Hours" htmlFor="approved-hours" className="block mb-1.5" />
            <Input
              id="approved-hours"
              type="number"
              step="0.5"
              min="0"
              value={approvedHours}
              onChange={(e) => setApprovedHours(e.target.value)}
              containerClassName="w-full" className="font-semibold"
              required
            />
            <p className="text-[11px] font-semibold text-muted-foreground mt-1.5">
              {isOffset && "This many hours will be credited to the employee's offset balance. "}
              It can be more or less than the {request.hours} hrs requested.
            </p>
          </div>

          <Button
            type="submit"
            disabled={submitting || !isValid}
            className="w-full h-11 rounded-xl font-bold shadow-md cursor-pointer"
          >
            <CheckCircle2 size={16} className="mr-1.5" />
            {submitting ? 'Approving...' : 'Confirm Approval'}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
