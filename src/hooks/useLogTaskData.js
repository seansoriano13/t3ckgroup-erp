import { useState, useEffect } from "react";
import { supabase } from "../lib/supabase";
import { getPermissionContext } from "../utils/permissions";
import { ACCESS_COLUMN, isHeadOrSuperAdminRow, isSuperAdminRow } from "../utils/personAccess";

export function useLogTaskData(isOpen, user) {
  const [categories, setCategories] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [availableHeads, setAvailableHeads] = useState([]);
  const [isLoadingData, setIsLoadingData] = useState(true);

  const { isHr, isSuperAdmin, isHead } = getPermissionContext(user);

  useEffect(() => {
    if (!user || !isOpen) return;

    const fetchDropdownData = async () => {
      setIsLoadingData(true);
      try {
        const { data: catData, error: catError } = await supabase
          .from("categories")
          .select("category_id, description, department, sub_department")
          .order("category_id");
        if (catError) console.error("Category Fetch Error:", catError);
        else if (catData) setCategories(catData);

        const userSubDept = user.sub_department || user.subDepartment;
        let empQuery = supabase
          .from("employees")
          .select(`id, name, department, sub_department, ${ACCESS_COLUMN}`)
          .neq("is_deleted", true);

        if (!isSuperAdmin && !isHr && isHead) {
          if (userSubDept)
            empQuery = empQuery.eq("sub_department", userSubDept);
          else empQuery = empQuery.eq("department", user.department);
        } else if (!isSuperAdmin && !isHr) {
          empQuery = empQuery.eq("id", user.id);
        }

        const { data: empData, error: empError } = await empQuery.order("name");
        if (empError) console.error("Employee Fetch Error:", empError);
        else if (empData) {
          // A Super Admin logs for everyone but the other Super Admins.
          setEmployees(isSuperAdmin ? empData.filter((e) => e.id === user.id || !isSuperAdminRow(e)) : empData);
        }

        const { data: headsData } = await supabase
          .from("employees")
          .select(
            `id, name, department, sub_department, is_head, ${ACCESS_COLUMN}`,
          )
          .neq("is_deleted", true)
          .order("name");

        if (headsData) {
          setAvailableHeads(headsData.filter(isHeadOrSuperAdminRow));
        }
      } catch (err) {
        console.error("Unexpected error fetching dropdowns:", err);
      } finally {
        setIsLoadingData(false);
      }
    };

    fetchDropdownData();
  }, [user, isHr, isHead, isSuperAdmin, isOpen]);

  return {
    categories,
    employees,
    availableHeads,
    isLoadingData,
    roles: { isHr, isHead, isSuperAdmin }
  };
}

