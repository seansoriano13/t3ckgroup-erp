import { useQuery } from "@tanstack/react-query";
import { isPickableType, requestTypeService } from "../services/requestTypeService";

export const REQUEST_TYPES_KEY = ["purchase-request-types"];

/**
 * The Purchase Request types, read once and shared. `types` is the whole list in order (switched-off ones
 * included, for labels and filters). `options` are the types a person may pick for a request with no SOR: the
 * ones that are on, Project aside; `currentId` (a type a request already holds that has since been switched
 * off) is kept so that request still shows what it holds. `defaultTypeId` is what a new request starts on: the
 * first type offered. Until the first read, or when it fails, `options` is empty and a new request is opened
 * without a type, which the database files under the first type that is on.
 */
export function useRequestTypes(currentId) {
  const { data: types = [], isLoading } = useQuery({
    queryKey: REQUEST_TYPES_KEY,
    queryFn: () => requestTypeService.list(),
    staleTime: 60 * 1000,
    refetchOnWindowFocus: true,
  });
  const pickable = types.filter((t) => isPickableType(t) && (t.active || t.id === currentId));
  return {
    types,
    isLoading,
    options: pickable.map((t) => ({ value: t.id, label: t.active ? t.label : `${t.label} (off)` })),
    defaultTypeId: pickable.find((t) => t.active)?.id ?? null,
  };
}
