import { useEffect, useMemo, useRef, useState } from "react"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import toast from "react-hot-toast"
import { Plus, Edit, Trash2 } from "lucide-react"
import Spinner from "@/components/ui/Spinner"
import { Button } from "@/components/ui/button"
import { employeeService } from "../services/employeeService"
import { useAuth } from "../context/AuthContext"
import { confirmDeleteToast } from "./ui/CustomToast"
import HRFormModal from "./hr/HRFormModal"
import CategoryForm from "./hr/CategoryForm"
import FilterBar from "./ui/FilterBar"
import { useIsPhone } from "@/hooks/useScreenBand"

/**
 * `addRequest` is a counter the page bumps when its header "Add Category"
 * (the page main action on this tab) is pressed; each bump opens the form.
 */
export default function HRCategoriesConfig({ addRequest = 0 }) {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  const {
    data: categories = [],
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["allCategories"],
    queryFn: () => employeeService.getAllCategories(),
  })

  const { data: employees = [] } = useQuery({
    queryKey: ["allEmployees"],
    queryFn: () => employeeService.getAllEmployees(),
  })

  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingCategory, setEditingCategory] = useState(null)
  const [searchTerm, setSearchTerm] = useState("")

  const openAdd = () => {
    setEditingCategory(null)
    setIsModalOpen(true)
  }

  // Open only on a new press, not when the tab remounts with an old count.
  const seenAddRequest = useRef(addRequest)
  useEffect(() => {
    if (addRequest !== seenAddRequest.current) {
      seenAddRequest.current = addRequest
      openAdd()
    }
  }, [addRequest])

  const openEdit = (cat) => {
    setEditingCategory(cat)
    setIsModalOpen(true)
  }

  const deleteMutation = useMutation({
    mutationFn: async (cat) => {
      const inUse = await employeeService.isCategoryInUse(cat.categoryId)
      if (inUse) {
        throw new Error(
          "This category is already used by existing tasks. Delete is blocked to prevent breaking task mappings.",
        )
      }
      return employeeService.deleteCategory(cat.id, user?.id)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["allCategories"] })
      toast.success("Category deleted.")
    },
    onError: (err) => toast.error(err?.message || "Failed to delete category."),
  })

  const filteredCategories = useMemo(() => {
    return categories.filter(
      (cat) =>
        cat.categoryId.toLowerCase().includes(searchTerm.toLowerCase()) ||
        cat.description.toLowerCase().includes(searchTerm.toLowerCase()) ||
        cat.department?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        cat.subDepartment?.toLowerCase().includes(searchTerm.toLowerCase()),
    )
  }, [categories, searchTerm])

  const phone = useIsPhone()

  const renderActions = (cat) => (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => openEdit(cat)}
        className="h-auto w-auto p-2 bg-mauve-3 hover:bg-mauve-4 text-foreground rounded-lg transition-colors inline-block"
        title="Edit Category"
      >
        <Edit size={16} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => {
          confirmDeleteToast(
            `Delete Category?`,
            `"${cat.categoryId}" will be permanently removed. This cannot be undone.`,
            () => deleteMutation.mutate(cat),
          )
        }}
        className="h-auto w-auto p-2 bg-red-3 hover:bg-red-6 text-destructive rounded-lg transition-colors inline-block"
        title="Delete Category"
        disabled={deleteMutation.isPending}
      >
        <Trash2 size={16} />
      </Button>
    </>
  )

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <FilterBar
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: "Search categories...",
        }}
      />

      <div className="bg-mauve-2 border border-mauve-4 rounded-xl shadow-lg overflow-x-auto">
        {isLoading ? (
          <div className="py-10 flex flex-col items-center justify-center gap-3">
            <Spinner size="md" />
            <p className="text-muted-foreground font-bold">
              Loading categories...
            </p>
          </div>
        ) : isError ? (
          <div className="p-8 text-center bg-red-a2 border-b border-red-a5">
            <p className="text-red-11 font-bold">Failed to load categories.</p>
          </div>
        ) : categories.length === 0 ? (
          <div className="p-8 text-center text-muted-foreground font-bold">
            No categories found. Add the first one.
          </div>
        ) : phone ? (
          filteredCategories.length > 0 ? (
            <ul className="divide-y divide-mauve-4">
              {filteredCategories.map((cat) => (
                <li key={cat.id} className="flex items-center gap-2 px-3 py-2 min-w-0">
                  <CategoryChip id={cat.categoryId} className="max-w-[35%]" />
                  <span className="flex-1 min-w-0 truncate text-sm text-mauve-11" title={cat.description}>
                    {cat.description}
                  </span>
                  <span className="flex shrink-0 gap-1">
                    {renderActions(cat)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-8 text-center text-muted-foreground font-bold">
              No categories found matching your search.
            </p>
          )
        ) : (
          <Table scrollCue={false}>
            <TableHeader>
              <TableRow>
                <TableHead>Category ID</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Sub-Department</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredCategories.length > 0 ? (
                filteredCategories.map((cat) => (
                  <TableRow
                    key={cat.id}
                  >
                    <TableCell>
                      <CategoryChip id={cat.categoryId} className="max-w-48" />
                    </TableCell>
                    <TableCell className="text-sm text-mauve-11 whitespace-normal break-words min-w-40">
                      {cat.description}
                    </TableCell>
                    <TableCell className="text-sm text-mauve-11">
                      {cat.department || "-"}
                    </TableCell>
                    <TableCell className="text-sm text-mauve-11">
                      {cat.subDepartment || "-"}
                    </TableCell>
                    <TableCell className="text-right space-x-2">
                      {renderActions(cat)}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan="5"
                    className="p-8 text-center text-muted-foreground font-bold"
                  >
                    No categories found matching your search.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </div>

      <CategoryFormModal
        isOpen={isModalOpen}
        category={editingCategory}
        onClose={() => setIsModalOpen(false)}
        rawCategories={categories}
        rawEmployees={employees}
      />
    </div>
  )
}

function CategoryChip({ id, className = "" }) {
  return (
    <span
      title={id}
      className={`inline-block truncate whitespace-nowrap align-middle text-xs font-bold text-foreground bg-mauve-3 px-2 py-1 rounded border border-mauve-4 ${className}`}
    >
      {id}
    </span>
  )
}

function CategoryFormModal({
  isOpen,
  category,
  onClose,
  rawCategories,
  rawEmployees,
}) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const isEditing = !!category

  const upsertMutation = useMutation({
    mutationFn: async (data) => {
      const actorId = user?.id || null
      if (isEditing)
        return employeeService.updateCategory(category.id, data, actorId)
      return employeeService.createCategory({ ...data, updatedBy: actorId })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["allCategories"] })
      toast.success(isEditing ? "Category updated!" : "Category added!")
      onClose()
    },
    onError: (err) => {
      toast.error(err?.message || "Failed to save category.")
    },
  })

  return (
    <HRFormModal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? "Edit Category" : "Add Category"}
      subtitle={
        isEditing
          ? `Category ID: ${category?.categoryId}`
          : "Define task categories"
      }
      icon={isEditing ? Edit : Plus}
      formId="category-form"
      isPending={upsertMutation.isPending}
      submitLabel={isEditing ? "Update Category" : "Add Category"}
    >
      <CategoryForm
        initialData={category}
        isEditing={isEditing}
        rawCategories={rawCategories}
        rawEmployees={rawEmployees}
        onSubmit={(data) => upsertMutation.mutate(data)}
      />
    </HRFormModal>
  )
}
