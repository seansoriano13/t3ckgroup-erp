/**
 * The submitted Transmittals that carry an IPAS, as links to their record windows (#1646), in number order.
 * `ipas.slips` is read from the database, which hands back only submitted, uncancelled slips the reader may see
 * (drafts and cancelled ones are left out there), so a Transmittal the reader may not open is never listed.
 * A slip with no id cannot be opened and shows as plain text. The PMS-style `returnTo` is not passed: the
 * Transmittal's own Close goes to the Transmittals list.
 */
export function slipLinks(ipas) {
  return (ipas?.slips ?? [])
    .filter((slip) => slip.number)
    .toSorted((a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true }))
    .map((slip) => ({
      key: slip.id ?? slip.number,
      text: slip.number,
      to: slip.id ? `/purchasing/transmittals/${slip.id}` : undefined,
    }));
}
