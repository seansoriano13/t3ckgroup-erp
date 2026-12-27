import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";

function Sample(props) {
  return (
    <Table {...props}>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow data-testid="row" className="extra">
          <TableCell data-testid="cell">Ada</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

describe("Table", () => {
  it("renders semantic table structure", () => {
    render(<Sample />);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getAllByRole("rowgroup")).toHaveLength(2);
    expect(
      screen.getByRole("columnheader", { name: "Name" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Ada" })).toBeInTheDocument();
  });

  it("passes className and props through", () => {
    render(<Sample className="min-w-[900px]" aria-label="People" />);
    const table = screen.getByRole("table", { name: "People" });
    expect(table).toHaveClass("min-w-[900px]");
    expect(screen.getByTestId("row")).toHaveClass("extra");
  });

  it("head handles clicks", () => {
    const onClick = vi.fn();
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead onClick={onClick}>Sort</TableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    screen.getByText("Sort").click();
    expect(onClick).toHaveBeenCalled();
  });
});

describe("Table column resizing", () => {
  const Resizable = () => (
    <Table tableId="t">
      <TableHeader>
        <TableRow>
          <TableHead id="a">A</TableHead>
          <TableHead id="b">B</TableHead>
          <TableHead>C</TableHead>
        </TableRow>
      </TableHeader>
    </Table>
  );

  it("only identified headers get a handle, and none without tableId", () => {
    localStorage.clear();
    const { unmount } = render(<Resizable />);
    expect(
      document.querySelectorAll("[data-slot=table-col-resizer]"),
    ).toHaveLength(2);
    unmount();
    render(<Sample />);
    expect(document.querySelector("[data-slot=table-col-resizer]")).toBeNull();
  });

  it("drag saves width (min 60) and double-click resets", () => {
    localStorage.clear();
    render(<Resizable />);
    const handle = document.querySelector("[data-slot=table-col-resizer]");
    fireEvent(
      handle,
      Object.assign(new Event("pointerdown", { bubbles: true }), {
        clientX: 100,
      }),
    );
    fireEvent(
      window,
      Object.assign(new Event("pointermove"), { clientX: 500 }),
    );
    fireEvent(window, new Event("pointerup"));
    const key = "erp_colwidths_anon_t";
    expect(JSON.parse(localStorage.getItem(key)).a).toBeGreaterThanOrEqual(60);
    fireEvent(
      window,
      Object.assign(new Event("pointermove"), { clientX: -9999 }),
    );
    fireEvent.doubleClick(handle);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}").a).toBeUndefined();
  });
});

describe("Table reset-columns overlay", () => {
  it("is absolutely positioned inside a hover group, not a layout row", () => {
    localStorage.setItem("erp_colwidths_anon_t", JSON.stringify({ a: 200 }));
    const { container } = render(
      <Table tableId="t">
        <TableHeader>
          <TableRow>
            <TableHead id="a">A</TableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    const btn = container.querySelector("[data-slot=table-reset-widths]");
    expect(btn).toBeInTheDocument();
    expect(btn.className).toContain("absolute");
    expect(btn.className).toContain("group-hover/table:opacity-100");
    expect(btn.parentElement.className).toContain("group/table");
    localStorage.clear();
  });
});

describe("Table scrollCue", () => {
  const setSize = (scrollWidth, clientWidth) => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(
      scrollWidth,
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      clientWidth,
    );
  };
  afterEach(() => vi.restoreAllMocks());

  it("shows a right-edge cue when the table overflows", () => {
    setSize(900, 300);
    const { container } = render(<Sample scrollCue />);
    expect(
      container.querySelector(
        '[data-slot="table-scroll-cue"][data-edge="right"]',
      ),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-edge="left"]'),
    ).not.toBeInTheDocument();
  });

  it("shows no cue when the table fits", () => {
    setSize(300, 300);
    const { container } = render(<Sample scrollCue />);
    expect(
      container.querySelector('[data-slot="table-scroll-cue"]'),
    ).not.toBeInTheDocument();
  });

  it("adds no cue when switched off", () => {
    setSize(900, 300);
    const { container } = render(<Sample scrollCue={false} />);
    expect(
      container.querySelector('[data-slot="table-scroll-cue"]'),
    ).not.toBeInTheDocument();
  });
});

describe("Table stackOnPhone", () => {
  function Cards({ onRow, onPick }) {
    return (
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead phone="select" />
            <TableHead phone="title">Ref</TableHead>
            <TableHead phone="badge">Status</TableHead>
            <TableHead>Buyer</TableHead>
            <TableHead phone="hide">Notes</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-testid="row" tabIndex={0} onClick={onRow}>
            <TableCell>
              <input type="checkbox" aria-label="pick" onChange={onPick} />
            </TableCell>
            <TableCell>PR-1</TableCell>
            <TableCell>Open</TableCell>
            <TableCell label="Assigned to">Ana</TableCell>
            <TableCell>secret</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
  }

  it("places each cell by role and label", () => {
    render(<Cards />);
    const cells = screen.getByTestId("row").querySelectorAll("td");
    expect(cells[1]).toHaveAttribute("data-phone", "title");
    expect(cells[2]).toHaveAttribute("data-phone", "badge");
    expect(cells[3]).toHaveAttribute("data-phone", "meta");
    expect(cells[3]).toHaveAttribute("data-label", "Assigned to");
    expect(cells[4]).toHaveAttribute("data-phone", "hide");
  });

  it("keeps a row's buttons on the card after the third line", () => {
    render(
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            {["One", "Two", "Three", "Four", "Actions"].map((name) => (
              <TableHead key={name}>{name}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-testid="row">
            <TableCell>1</TableCell>
            <TableCell>2</TableCell>
            <TableCell>3</TableCell>
            <TableCell>4</TableCell>
            <TableCell label="">
              <button>Withdraw</button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const cells = screen.getByTestId("row").querySelectorAll("td");
    expect(cells[2]).toHaveAttribute("data-phone", "meta");
    expect(cells[3]).toHaveAttribute("data-phone", "hide");
    expect(cells[4]).toHaveAttribute("data-phone", "meta");
  });

  it("falls back to the heading text as the label", () => {
    render(
      <Table stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead>Buyer</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell data-testid="c">Ana</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByTestId("c")).toHaveAttribute("data-label", "Buyer");
  });

  it("keeps row click, focus and the checkbox working", () => {
    const onRow = vi.fn();
    const onPick = vi.fn();
    render(<Cards onRow={onRow} onPick={onPick} />);
    const row = screen.getByTestId("row");
    row.focus();
    expect(row).toHaveFocus();
    fireEvent.click(screen.getByText("PR-1"));
    expect(onRow).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("pick"));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("does nothing to a table without the prop", () => {
    render(<Sample />);
    expect(screen.getByTestId("cell")).not.toHaveAttribute("data-phone");
  });
});

describe("Table columns without a saved width", () => {
  it("get a default width instead of collapsing", () => {
    localStorage.setItem("erp_colwidths_anon_t", JSON.stringify({ a: 200 }));
    render(
      <Table tableId="t">
        <TableHeader>
          <TableRow>
            <TableHead id="a">A</TableHead>
            <TableHead id="new">New</TableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    const [a, added] = screen.getAllByRole("columnheader");
    expect(a.style.width).toBe("200px");
    expect(added.style.width).toBe("160px");
    localStorage.clear();
  });
});
