/** One titled part of the supplier page. */
export default function SupplierSection({ id, title, aside, children }) {
  return (
    <section id={id} className="scroll-mt-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="font-brand text-lg text-balance text-foreground">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
