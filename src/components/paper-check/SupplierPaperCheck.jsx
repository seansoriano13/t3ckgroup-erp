import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Link2Off, TriangleAlert } from "lucide-react";

import { usePhoneTheme } from "@/components/paper-check/usePhoneTheme";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import { FieldBox } from "@/components/ui/FieldBox";
import { Image } from "@/components/ui/image";
import { Input } from "@/components/ui/input";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { paperCheckSupplierService as service } from "@/services/paperCheckSupplierService";

// 16px text, so a phone doesn't zoom in on the box.
const BOX = "h-12 text-base";
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const Frame = ({ children }) => (
  <div className="mx-auto w-full max-w-md space-y-6 px-1 pt-2 pb-16 sm:pt-8">
    <div className="flex items-center gap-2.5">
      <Image src="/tg-logo.svg" alt="" className="h-7 w-auto" />
      <span className="font-brand text-lg tracking-tight text-foreground">
        <span className="text-red-9">T3CK</span>GROUP
      </span>
    </div>
    {children}
  </div>
);

const Closed = () => (
  <Frame>
    <EmptyState icon={Link2Off} title="This link is closed" description="If we still need your answers, ask the person who sent it for a new link." />
  </Frame>
);

function Result({ result }) {
  if (!result) return null;
  const match = result === "match";
  const Icon = match ? Check : TriangleAlert;
  return (
    <p className={cn("flex shrink-0 items-center gap-1.5 text-sm font-semibold", match ? "text-green-12" : "text-red-11")}>
      <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
      {match ? "Matches" : "Different"}
    </p>
  );
}

/**
 * The supplier's page (#2007): type what the papers say, hear only Matches or Different.
 * Nothing of ours but the company name and the PO number ever reaches it.
 */
export default function SupplierPaperCheck({ token }) {
  usePhoneTheme();
  const [values, setValues] = useState({});
  // The last send's answer; from then on it is what the page shows.
  const [sent, setSent] = useState(null);
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ["paper-check", token],
    queryFn: () => service.open(token),
    enabled: Boolean(token),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
  });
  const submit = useMutation({ mutationFn: () => service.submit(token, values), onSuccess: setSent });

  const company = data?.company;
  useEffect(() => {
    if (company) document.title = `Check the papers · PO ${data.po_number}`;
  }, [company, data?.po_number]);

  if (!token || error?.reason === "closed" || submit.error?.reason === "closed") return <Closed />;
  if (error) {
    return (
      <Frame>
        <QueryError title={error.message} onRetry={refetch} />
      </Frame>
    );
  }
  if (isPending) {
    return (
      <Frame>
        <PageLoading label="the page" />
      </Frame>
    );
  }

  const facts = sent?.facts ?? data.facts;
  const done = sent?.done === true;
  const triesLeft = sent?.tries_left ?? data.tries_left;
  const different = facts.filter((fact) => fact.result === "different").length;

  if (done) {
    return (
      <Frame>
        <div className="space-y-2" role="status">
          <h1 className="font-brand text-2xl leading-tight text-foreground">{different === 0 ? "Everything matches" : "We have your answers"}</h1>
          <p className="text-sm text-muted-foreground">
            {different === 0
              ? `Thank you. There is nothing else to do for PO ${data.po_number}.`
              : `${count(different, "answer")} did not match. Our purchasing team at ${data.company} will contact you about PO ${data.po_number}.`}
          </p>
        </div>
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {facts.map((fact) => (
            <li key={fact.key} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="min-w-0 text-foreground">{fact.label}</span>
              <Result result={fact.result} />
            </li>
          ))}
        </ul>
      </Frame>
    );
  }

  const asksProducts = facts.some((fact) => /^(product|quantity):/.test(fact.key));
  const complete = facts.every((fact) => values[fact.key]?.trim());
  const edit = (key, value) => setValues((prev) => ({ ...prev, [key]: value }));

  return (
    <Frame>
      <div className="space-y-2">
        <h1 className="font-brand text-2xl leading-tight break-words text-foreground">Check the papers for PO {data.po_number}</h1>
        <p className="text-sm text-muted-foreground">
          {data.company} asks you to check these before anything ships. Type each one exactly as your papers show it. It takes about two minutes.
        </p>
        {asksProducts && <p className="text-sm text-muted-foreground">Product 1 is the first item on the PO, Product 2 the second, and so on.</p>}
      </div>

      {different > 0 && (
        <p role="alert" className="rounded-xl border border-red-7 bg-red-3/40 p-3 text-sm font-medium text-red-11">
          {count(different, "answer")} did not match. Check your papers, correct what is marked Different and send again. You can send {count(triesLeft, "more time")}.
        </p>
      )}

      <form
        aria-label="Your papers"
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (complete && !submit.isPending) submit.mutate();
        }}
      >
        {facts.map((fact) => {
          const id = `fact-${fact.key}`;
          const Control = fact.key === "consignee_address" ? Textarea : Input;
          const typed = values[fact.key] ?? "";
          return (
            <div key={fact.key} className="space-y-1.5">
              <FieldBox label={fact.label} htmlFor={id} plain bare>
                <Control
                  id={id}
                  value={typed}
                  maxLength={500}
                  autoComplete="off"
                  inputMode={fact.key === "weight" || fact.key.startsWith("quantity:") ? "decimal" : undefined}
                  aria-invalid={fact.result === "different" || undefined}
                  // What already matched stays as typed, so only the marked ones are redone.
                  readOnly={fact.result === "match" && typed !== ""}
                  className={fact.key === "consignee_address" ? "min-h-24 text-base" : BOX}
                  onChange={(event) => edit(fact.key, event.target.value)}
                />
              </FieldBox>
              <Result result={fact.result} />
            </div>
          );
        })}

        {submit.error && (
          <p role="alert" className="text-sm font-medium text-red-11">
            {submit.error.message}
          </p>
        )}
        <div className="space-y-2">
          <Button type="submit" className="h-12 w-full rounded-xl text-base font-semibold" disabled={!complete || submit.isPending}>
            {submit.isPending ? "Checking…" : "Send"}
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            {complete ? different > 0 ? `You can send ${count(triesLeft, "more time")}.` : `You can send ${count(triesLeft, "time")} in all.` : "Fill in every box to send."}
          </p>
        </div>
      </form>
    </Frame>
  );
}
