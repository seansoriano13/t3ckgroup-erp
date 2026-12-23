import { useState, useEffect, useMemo } from "react"
import { Shield, ChevronDown, EyeOff, X } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import DeptSubDeptSelector from "./DeptSubDeptSelector"
import Dropdown from "../ui/Dropdown"
import { getAllOverridableEntries } from "@/constants/navigation"
import { getPermissionContext } from "@/utils/permissions"
import { assignableDepartments, currentDepartment } from "@/utils/compareDepartment"
import { FieldBox } from "@/components/ui/FieldBox";
import AccessGroupPicker from "@/components/access/AccessGroupPicker"
import { heldRights, switchesFromGroups } from "@/components/access/accessGroups"

export default function EmployeeForm({
  initialData,
  onSubmit,
  formId = "employee-form",
  rawCategories = [],
  rawEmployees = [],
  rawCompanies = [],
  accessGroups = [],
  initialGroupIds = [],
  groupRefusals = {},
}) {
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    department: "",
    subDepartment: "",
    role: "",
    isHead: false,
    call_sign: "",
    employment_status: "",
    sil_hours_balance: 0,
    offset_hours_balance: 0,
    companyId: null,
    ...initialData,
  })

  const [hasAutoGranted, setHasAutoGranted] = useState(false)

  // Access Groups switched on or off in this form, over what they start from:
  // the groups they are in, or Task Flow alone for a new employee.
  const [groupToggles, setGroupToggles] = useState({})
  const isNew = !initialData?.id
  // A default is a starting group found by key. One that was removed, no longer
  // gives its own right, or is locked for the viewer is simply not picked.
  const isDefault = (group, key) =>
    group.key === key && group.rights.some((r) => r.key === key) && !groupRefusals[group.id]
  const startsIn = (group) => (isNew ? isDefault(group, "task_flow") : initialGroupIds.includes(group.id))
  const pickedGroups = accessGroups.filter((g) => groupToggles[g.id] ?? startsIn(g))
  const toggleGroup = (id, on) => setGroupToggles((prev) => ({ ...prev, [id]: on }))
  const giveByDefault = (key) => {
    const group = accessGroups.find((g) => isDefault(g, key))
    if (group) toggleGroup(group.id, true)
  }

  useEffect(() => {
    // The form is reseeded whenever the record it edits changes; without
    // this it would keep showing the previously-opened employee.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFormData({
      name: "",
      email: "",
      department: "",
      subDepartment: "",
      role: "",
      isHead: false,
      call_sign: "",
      hiddenNavKeys: [],
      employment_status: "",
      sil_hours_balance: 0,
      offset_hours_balance: 0,
      companyId: null,
      ...initialData,
    })
    setHasAutoGranted(false)
    setGroupToggles({})
  }, [initialData])

  const uniqueDepts = useMemo(() => {
    const fromCategories = [
      ...new Set(rawCategories.map((c) => c.department).filter(Boolean)),
    ].sort()
    if (!fromCategories.includes("SALES")) {
      fromCategories.push("SALES")
    }
    return assignableDepartments(fromCategories)
  }, [rawCategories])

  const uniqueSubDepts = useMemo(() => {
    const dept = formData.department
    if (!dept) return []

    let subDepts = [
      ...new Set(
        rawCategories
          .filter((c) => c.department === dept)
          .map((c) => c.subDepartment)
          .filter(Boolean),
      ),
    ]

    // Manual injections for specific departments
    if (dept === "SALES") {
      ;["GOV", "NGO", "SALES"].forEach((s) => {
        if (!subDepts.includes(s)) subDepts.push(s)
      })
    }
    if (dept === "OPERATIONS") {
      if (!subDepts.includes("MARKETING")) subDepts.push("MARKETING")
    }

    // Also include sub-depts already assigned to employees in this dept
    const fromEmps = rawEmployees
      .filter((e) => e.department === dept)
      .map((e) => e.subDepartment)
      .filter(Boolean)

    return [...new Set([...subDepts, ...fromEmps])].sort()
  }, [rawCategories, rawEmployees, formData.department])

  // What the groups picked above would permit, live — the override list only
  // ever shows entries they already grant, since hiding one they deny would
  // be a no-op and confusing to present as a choice.
  const accessRights = Object.fromEntries(heldRights(pickedGroups).map((r) => [r.key, r.level]))
  const ctx = getPermissionContext({ ...formData, ...switchesFromGroups(pickedGroups), accessRights })
  const permittedEntries = getAllOverridableEntries().filter((entry) => entry.isPermitted(ctx))

  const toggleHiddenKey = (key) =>
    setFormData((prev) => {
      const hiddenNavKeys = prev.hiddenNavKeys || []
      return {
        ...prev,
        hiddenNavKeys: hiddenNavKeys.includes(key)
          ? hiddenNavKeys.filter((k) => k !== key)
          : [...hiddenNavKeys, key],
      }
    })

  const handleSubmit = (e) => {
    e.preventDefault()
    // A newly set "Super Admin" is saved as Executive (#1851); one nobody touched stays until HR moves it.
    const moved = formData.department !== initialData?.department
    const groupIds = pickedGroups.map((g) => g.id)
    onSubmit({
      ...formData,
      ...(moved ? { department: currentDepartment(formData.department) } : {}),
      groupIds,
      addGroupIds: groupIds.filter((id) => !initialGroupIds.includes(id)),
      removeGroupIds: initialGroupIds.filter((id) => !groupIds.includes(id)),
    })
  }

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-5">
      {/* 1. EMPLOYEE NAME, EMAIL, ROLE & CALL SIGN */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
        <FieldBox label="Full Name" required bare className="sm:col-span-2">
          <Input
            required
            type="text"
            placeholder="Employee Full Name"
            value={formData.name}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, name: e.target.value }))
            }
            autoComplete="off"
          />
        </FieldBox>

        <FieldBox label="Google Auth Email" required bare>
          <Input
            required
            type="email"
            placeholder="e.g. juan@t3ckgroup.com"
            value={formData.email}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, email: e.target.value }))
            }
          />
        </FieldBox>

        <FieldBox label="Job Role / Title" bare>
          <Input
            type="text"
            value={formData.role}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, role: e.target.value }))
            }
            placeholder="e.g. Marketing Assistant"
          />
        </FieldBox>

        <FieldBox label="Call Sign" bare>
          <Input
            type="text"
            inputMode="numeric"
            value={formData.call_sign ?? ""}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, call_sign: e.target.value }))
            }
            placeholder="e.g. 101 (unique, optional)"
            autoComplete="off"
          />
        </FieldBox>
      </div>

      <DeptSubDeptSelector
        department={formData.department}
        subDepartment={formData.subDepartment}
        onDepartmentChange={(val) => {
          // Retail is open to Sales by default: moving someone into SALES
          // picks the group. It stays a plain switch — turn it off below.
          if (val === "SALES" && formData.department !== "SALES") giveByDefault("retail")
          setFormData((prev) => ({ ...prev, department: val }))
        }}
        onSubDepartmentChange={(val) => {
          // Bug Reports is open to the IT Team by default, the same way
          // Retail follows SALES above.
          const isIt = (v) => String(v ?? "").trim().toUpperCase() === "IT"
          if (isIt(val) && !isIt(formData.subDepartment)) giveByDefault("bug_reports")
          setFormData((prev) => ({ ...prev, subDepartment: val }))
        }}
        uniqueDepts={uniqueDepts}
        uniqueSubDepts={uniqueSubDepts}
      />

      {/* Company (issue #142) — nullable; a blank entry is filed as a blank
          on the printed forms rather than guessed. */}
      <FieldBox label="Name of Company" bare className="mb-6">
        <Dropdown
          usePortal={true}
          placement="bottom-start"
          trigger={({ isOpen }) => (
            <Button
              type="button"
              variant="ghost"
              className="w-full h-10 justify-between rounded-xl border border-border bg-card px-3 text-sm text-foreground text-left outline-none font-medium flex items-center cursor-pointer hover:bg-card"
            >
              {rawCompanies.find((c) => c.id === formData.companyId)?.name || (
                <span className="text-muted-foreground/50">-- No company set --</span>
              )}
              <ChevronDown size={14} className={`text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
            </Button>
          )}
        >
          {({ close }) => (
            <div className="p-1 flex flex-col min-w-[220px]">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setFormData((prev) => ({ ...prev, companyId: null }))
                  close()
                }}
                className={`h-auto justify-start px-3 py-2 text-[13px] text-left rounded-lg transition-colors font-semibold cursor-pointer ${
                  !formData.companyId ? "bg-muted/80 text-foreground font-bold hover:bg-muted/80" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                -- No company set --
              </Button>
              {rawCompanies.map((company) => (
                <Button
                  key={company.id}
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setFormData((prev) => ({ ...prev, companyId: company.id }))
                    close()
                  }}
                  className={`h-auto justify-start px-3 py-2 text-[13px] text-left rounded-lg transition-colors font-semibold cursor-pointer ${
                    formData.companyId === company.id ? "bg-muted/80 text-foreground font-bold hover:bg-muted/80" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {company.name}
                </Button>
              ))}
            </div>
          )}
        </Dropdown>
      </FieldBox>

      {/* Employment Status, SIL Balance & Offset Balance */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6 pt-4 mt-2 border-t border-border/50">
        <FieldBox label="Employment Status" bare>
          <Dropdown
            usePortal={true}
            placement="bottom-start"
            trigger={({ isOpen }) => (
              <Button
                type="button"
                variant="ghost"
                className="w-full h-10 justify-between rounded-xl border border-border bg-card px-3 text-sm text-foreground text-left outline-none font-medium flex items-center cursor-pointer hover:bg-card"
              >
                {formData.employment_status || <span className="text-muted-foreground/50">-- Select Status --</span>}
                <ChevronDown size={14} className={`text-muted-foreground transition-transform ${isOpen ? "rotate-180" : ""}`} />
              </Button>
            )}
          >
            {({ close }) => (
              <div className="p-1 flex flex-col min-w-[150px]">
                {["Regular", "Probationary", "OJT"].map(status => (
                  <Button
                    key={status}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setFormData(prev => {
                        const willBeRegular = status === "Regular";
                        const wasRegularInitially = initialData?.employment_status === "Regular";
                        let newSil = parseFloat(prev.sil_hours_balance) || 0;
                        let newlyGranted = hasAutoGranted;
                        
                        if (willBeRegular && !wasRegularInitially && !hasAutoGranted) {
                          newSil += 40;
                          newlyGranted = true;
                        } else if (!willBeRegular && !wasRegularInitially && hasAutoGranted) {
                          newSil = Math.max(0, newSil - 40);
                          newlyGranted = false;
                        }
                        
                        setHasAutoGranted(newlyGranted);
                        
                        return { 
                          ...prev, 
                          employment_status: status,
                          sil_hours_balance: newSil
                        };
                      });
                      close();
                    }}
                    className={`h-auto justify-start px-3 py-2 text-[13px] text-left rounded-lg transition-colors font-semibold cursor-pointer ${
                      formData.employment_status === status ? "bg-muted/80 text-foreground font-bold hover:bg-muted/80" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {status}
                  </Button>
                ))}
              </div>
            )}
          </Dropdown>
        </FieldBox>

        <FieldBox
          label={<><span>SIL Hours Balance</span>
            {hasAutoGranted && (
              <span className="text-green-500 font-bold ml-2">+40 hrs auto-granted</span>
            )}</>}
          htmlFor="sil-balance"
          bare
        >
          <Input
            id="sil-balance"
            type="number"
            step="0.5"
            value={formData.sil_hours_balance}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, sil_hours_balance: parseFloat(e.target.value) || 0 }))
            }
          />
        </FieldBox>

        <FieldBox label="Offset Hours Balance" bare>
          <Input
            type="number"
            step="0.5"
            value={formData.offset_hours_balance}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, offset_hours_balance: parseFloat(e.target.value) || 0 }))
            }
          />
        </FieldBox>
      </div>

      <div className="space-y-3 pt-4 mt-2 border-t border-border/50">
        <FieldBox label={<><Shield size={12} /> System Access Rights</>} />
        {/* Heading a department is a fact about the person, not an Access Group. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <AccessSwitch
            label="Department Head"
            description="Grant approval rights for this dept"
            icon={Shield}
            checked={formData.isHead}
            onChange={(val) =>
              setFormData((prev) => ({ ...prev, isHead: val }))
            }
            activeColor="bg-amber-3 text-amber-10"
            hoverColor="group-hover:bg-amber-2"
          />
        </div>
        <AccessGroupPicker
          groups={accessGroups}
          selected={new Set(pickedGroups.map((g) => g.id))}
          refusals={groupRefusals}
          onToggle={toggleGroup}
        />
      </div>

      {/* Hidden-from-navigation override (#133-135). Presentation only: this
          can never grant anything the toggles above deny, and it cannot
          hide an entry HR just revoked here — the list always reflects the
          current toggle state, live. */}
      <div className="space-y-3 pt-4 mt-2 border-t border-border/50">
        <div className="flex items-center justify-between">
          <FieldBox label={<><EyeOff size={12} /> Hidden From Navigation</>} />
          {formData.hiddenNavKeys?.length > 0 && (
            <Button
              type="button"
              variant="link"
              onClick={() => setFormData((prev) => ({ ...prev, hiddenNavKeys: [] }))}
              className="h-auto p-0 text-label font-bold text-muted-foreground hover:text-foreground uppercase tracking-widest flex items-center gap-1 cursor-pointer"
            >
              <X size={11} /> Clear all
            </Button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          This controls what is shown in this employee's sidebar, not what
          they are permitted to do. It can only hide entries their Access
          Groups above already grant — it can never reveal anything those
          rights deny.
        </p>
        {permittedEntries.length === 0 ? (
          <p className="text-[11px] text-muted-foreground/70 italic">
            Nothing to hide yet — this employee's access rights don't grant any navigation entries.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {permittedEntries.map((entry) => {
              const hidden = (formData.hiddenNavKeys || []).includes(entry.key)
              return (
                <div
                  key={entry.key}
                  onClick={() => toggleHiddenKey(entry.key)}
                  className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-muted/20 hover:bg-muted/40 cursor-pointer transition-colors select-none"
                >
                  <div>
                    <p className={`text-xs font-bold ${hidden ? "text-muted-foreground line-through" : "text-foreground"}`}>
                      {entry.label}
                    </p>
                    <p className="text-[10px] text-muted-foreground font-medium">{entry.group}</p>
                  </div>
                  <div onClick={(e) => e.stopPropagation()}>
                    <Switch
                      className="data-checked:bg-foreground data-checked:text-background"
                      checked={hidden}
                      onCheckedChange={() => toggleHiddenKey(entry.key)}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </form>
  )
}

function AccessSwitch({
  label,
  description,
  icon: Icon,
  checked,
  onChange,
  activeColor,
  hoverColor,
}) {
  return (
    <div
      onClick={() => onChange(!checked)}
      className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border bg-muted/20 hover:bg-muted/40 cursor-pointer transition-colors group select-none"
    >
      {/* The icon tile keeps its size when a long description wraps, so every card's icon and name line up. */}
      <div className="flex min-w-0 items-center gap-3">
        <div
          className={`w-10 h-10 shrink-0 rounded-lg flex items-center justify-center transition-colors ${checked ? activeColor : `bg-muted text-muted-foreground ${hoverColor}`}`}
        >
          <Icon size={18} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold text-foreground">{label}</p>
          {/* The description reads at 12px under the 14px name, not a hard-to-read 10px. */}
          <p className="text-xs text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
        <Switch
          className="data-checked:bg-foreground data-checked:text-background"
          checked={checked}
          onCheckedChange={onChange}
        />
      </div>
    </div>
  )
}
