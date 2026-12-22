import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { hrSettingsService } from '../../services/hrSettingsService';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../ui/button';
import { Edit2, Plus, Trash2, CheckCircle2, XCircle, ChevronUp, ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { Input } from '../ui/input';
import { confirmActionToast } from '../ui/CustomToast';
import PageLoading from '../ui/PageLoading';
import SettingsCard from '../settings/SettingsCard';

export default function LeaveCategoriesConfig() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [newLabel, setNewLabel] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editLabel, setEditLabel] = useState('');

  const { data: categories = [], isLoading } = useQuery({
    queryKey: ['hrLeaveCategories'],
    queryFn: () => hrSettingsService.getLeaveCategories(true),
  });

  const addMutation = useMutation({
    mutationFn: (label) => hrSettingsService.addLeaveCategory(label, user?.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['hrLeaveCategories'] });
      toast.success('Category added successfully');
      setNewLabel('');
    },
    onError: (err) => toast.error('Failed to add category: ' + err.message),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, updates }) => hrSettingsService.updateLeaveCategory(id, updates, user?.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['hrLeaveCategories'] });
      toast.success('Category updated successfully');
      setEditingId(null);
    },
    onError: (err) => toast.error('Failed to update category: ' + err.message),
  });

  const reorderMutation = useMutation({
    mutationFn: (ordering) => hrSettingsService.reorderLeaveCategories(ordering, user?.id),
    onMutate: async (ordering) => {
      await queryClient.cancelQueries({ queryKey: ['hrLeaveCategories'] });
      const previousCategories = queryClient.getQueryData(['hrLeaveCategories']);
      
      // Optimistically update the cache with the new sort order
      if (previousCategories) {
        const optimisticCategories = previousCategories.map(cat => {
          const update = ordering.find(o => o.id === cat.id);
          return update ? { ...cat, sort_order: update.sort_order } : cat;
        });
        optimisticCategories.sort((a, b) => a.sort_order - b.sort_order);
        queryClient.setQueryData(['hrLeaveCategories'], optimisticCategories);
      }
      
      return { previousCategories };
    },
    onError: (err, ordering, context) => {
      if (context?.previousCategories) {
        queryClient.setQueryData(['hrLeaveCategories'], context.previousCategories);
      }
      toast.error('Failed to reorder categories: ' + err.message);
    },
    onSettled: () => {
      // Still invalidate to ensure we're in sync with the server eventually
      queryClient.invalidateQueries({ queryKey: ['hrLeaveCategories'] });
      queryClient.invalidateQueries({ queryKey: ['activeLeaveCategories'] });
    },
  });

  const moveCategory = (index, direction) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= categories.length) return;

    const reordered = [...categories];
    [reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]];

    // The mutation takes the array of { id, sort_order } mappings
    reorderMutation.mutate(
      reordered.map((cat, i) => ({ id: cat.id, sort_order: i + 1 }))
    );
  };

  const handleAdd = (e) => {
    e.preventDefault();
    if (!newLabel.trim()) return;
    addMutation.mutate(newLabel.trim());
  };

  const handleSaveEdit = (id) => {
    if (!editLabel.trim()) return;
    updateMutation.mutate({ id, updates: { label: editLabel.trim() } });
  };

  const toggleActive = (id, label, currentStatus) => {
    if (!currentStatus) {
      updateMutation.mutate({ id, updates: { is_active: true } });
      return;
    }

    confirmActionToast(
      'Deactivate Category?',
      `"${label}" will no longer be available for employees to select when applying for leave.`,
      'Confirm Deactivation',
      'deactivate',
      () => updateMutation.mutate({ id, updates: { is_active: false } }),
    );
  };

  if (isLoading) return <PageLoading label="leave categories" />;

  return (
    <SettingsCard title="Leave categories" description="Manage the categories available to employees when applying for leaves.">
      <div className="p-5">
        {/* The button is 40px (h-10), as tall as the name box beside it, so the two read as one row. */}
        <form onSubmit={handleAdd} className="flex items-center gap-2 mb-6">
          <Input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="New category name..."
            containerClassName="flex-1 min-w-0"
            disabled={addMutation.isPending}
          />
          <Button type="submit" disabled={!newLabel.trim() || addMutation.isPending} className="h-10 shrink-0 rounded-xl font-bold">
            {/* "Category" drops on phones so the name box keeps room for its hint. */}
            <Plus size={16} /> <span>Add<span className="max-sm:hidden"> Category</span></span>
          </Button>
        </form>

        <div className="space-y-2">
          {categories.length === 0 ? (
            // The same dashed empty box as the other Settings lists, not a lone line of italic text.
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No categories configured.</p>
          ) : (
            categories.map((cat, index) => (
              <div key={cat.id} className={`flex items-center justify-between p-3 max-sm:px-2.5 rounded-xl border ${cat.is_active ? 'bg-card border-border' : 'bg-muted/30 border-dashed border-border/50 opacity-75'}`}>
                <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
                  <div className="flex flex-col -my-1">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => moveCategory(index, -1)}
                      disabled={index === 0 || reorderMutation.isPending}
                      className="h-auto w-auto p-0.5 text-muted-foreground hover:text-foreground hover:bg-transparent disabled:opacity-25 disabled:cursor-not-allowed"
                      title="Move up"
                    >
                      <ChevronUp size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => moveCategory(index, 1)}
                      disabled={index === categories.length - 1 || reorderMutation.isPending}
                      className="h-auto w-auto p-0.5 text-muted-foreground hover:text-foreground hover:bg-transparent disabled:opacity-25 disabled:cursor-not-allowed"
                      title="Move down"
                    >
                      <ChevronDown size={14} />
                    </Button>
                  </div>
                  <div className={`w-2 h-2 rounded-full ${cat.is_active ? 'bg-green-10' : 'bg-muted-foreground'}`} />
                  {editingId === cat.id ? (
                    <Input
                      autoFocus
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      className="flex-1 h-9"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveEdit(cat.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                    />
                  ) : (
                    <span className={`min-w-0 break-words font-semibold text-sm ${!cat.is_active && 'text-muted-foreground line-through'}`}>{cat.label}</span>
                  )}
                </div>
                <div className="ml-2 flex shrink-0 items-center gap-1 sm:ml-4 sm:gap-2">
                  {editingId === cat.id ? (
                    <>
                      <Button variant="ghost" size="icon-sm" onClick={() => handleSaveEdit(cat.id)} className="h-auto w-auto p-1.5 text-green-11 hover:bg-green-3 rounded-lg transition-colors">
                        <CheckCircle2 size={16} />
                      </Button>
                      <Button variant="ghost" size="icon-sm" onClick={() => setEditingId(null)} className="h-auto w-auto p-1.5 text-muted-foreground hover:bg-muted rounded-lg transition-colors">
                        <XCircle size={16} />
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => {
                          setEditingId(cat.id);
                          setEditLabel(cat.label);
                        }}
                        className="h-auto w-auto p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors"
                        title="Rename Category"
                      >
                        <Edit2 size={15} />
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => toggleActive(cat.id, cat.label, cat.is_active)}
                        className={`h-auto px-2 py-1.5 text-xs font-bold rounded-lg sm:px-3 transition-[color,background-color,border-color,box-shadow,opacity] ${cat.is_active ? 'bg-destructive/10 text-destructive border-destructive/20 hover:bg-destructive/20' : 'bg-green-3 text-green-11 border-green-6 hover:bg-green-4'}`}
                      >
                        {cat.is_active ? 'Deactivate' : 'Reactivate'}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </SettingsCard>
  );
}
