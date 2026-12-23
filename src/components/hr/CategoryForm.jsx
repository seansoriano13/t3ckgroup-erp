import { useState, useMemo } from "react"
import DeptSubDeptSelector from "./DeptSubDeptSelector"
import { assignableDepartments, currentDepartment } from "@/utils/compareDepartment"
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";

export default function CategoryForm({
  initialData,
  onSubmit,
  formId = "category-form",
  isEditing = false,
  rawCategories = [],
  rawEmployees = [],
}) {
  const [formData, setFormData] = useState({
    categoryId: "",
    description: "",
    department: "",
    subDepartment: "",
    ...initialData,
  })

  const uniqueDepts = useMemo(() => {
    const fromCategories = rawCategories.map((c) => c.department)
    const fromEmployees = rawEmployees.map((e) => e.department)
    return assignableDepartments([...fromCategories, ...fromEmployees])
  }, [rawCategories, rawEmployees])

  const uniqueSubDepts = useMemo(() => {
    const dept = formData.department
    if (!dept) return []

    const fromEmployees = rawEmployees
      .filter((e) => e.department === dept)
      .map((e) => e.subDepartment)

    const fromCategories = rawCategories
      .filter((c) => c.department === dept)
      .map((c) => c.subDepartment)

    return [...new Set([...fromEmployees, ...fromCategories])]
      .filter((s) => typeof s === "string" && s.trim())
      .sort()
  }, [rawEmployees, rawCategories, formData.department])

  const handleSubmit = (e) => {
    e.preventDefault()
    // As on the employee form (#1851).
    const moved = formData.department !== initialData?.department
    onSubmit(moved ? { ...formData, department: currentDepartment(formData.department) } : formData)
  }

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-4">
        <div className="group">
          <FieldBox label="Category ID" className="mb-1.5 block ml-1" />
          <Input
            required
            type="text"
            value={formData.categoryId}
            disabled={isEditing}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, categoryId: e.target.value }))
            }
            containerClassName="w-full" className="font-medium disabled:opacity-60"
          />
        </div>

        <div className="group">
          <FieldBox label="Description" className="mb-1.5 block ml-1" />
          <Input
            required
            type="text"
            value={formData.description}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, description: e.target.value }))
            }
            containerClassName="w-full" className="font-medium"
          />
        </div>
      </div>

      <DeptSubDeptSelector
        department={formData.department}
        subDepartment={formData.subDepartment}
        onDepartmentChange={(val) =>
          setFormData((prev) => ({ ...prev, department: val }))
        }
        onSubDepartmentChange={(val) =>
          setFormData((prev) => ({ ...prev, subDepartment: val }))
        }
        uniqueDepts={uniqueDepts}
        uniqueSubDepts={uniqueSubDepts}
      />
    </form>
  )
}
