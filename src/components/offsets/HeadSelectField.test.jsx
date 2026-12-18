import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import HeadSelectField from './HeadSelectField';

vi.mock('../../services/employeeService', () => ({ employeeService: { getAllEmployees: vi.fn() } }));
vi.mock('@/components/ui/SelectField', () => ({
  SelectField: ({ options, value }) => (
    <ul data-value={value ?? ''}>{options.map((o) => <li key={o.value} data-group={o.group ?? ''}>{o.label}</li>)}</ul>
  ),
}));

import { employeeService } from '../../services/employeeService';

// Shaped like employeeService.getAllEmployees rows (camelCase subDepartment).
const head = (id, name, department, subDepartment = null) => ({ id, name, department, subDepartment, isHead: true });
const all = [
  head('a', 'Abe', 'Admin'),
  head('g', 'Grace', 'Sales', 'NGO'),
  head('s', 'Shara', 'Sales', 'NGO'),
  head('t', 'Tom', 'Tech'),
];

function setup(employee) {
  employeeService.getAllEmployees.mockResolvedValue(all);
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HeadSelectField employee={employee} value={null} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe('HeadSelectField', () => {
  beforeEach(() => vi.clearAllMocks());

  it('explains a tie, picks nothing, lists team heads first with departments', async () => {
    const onChange = setup({ department: 'Sales', sub_department: 'NGO' });
    expect(await screen.findByText('Your team has 2 heads. Pick the one you report to.')).toBeTruthy();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items.slice(0, 2)).toEqual(['Grace (Sales / NGO)', 'Shara (Sales / NGO)']);
    const groups = screen.getAllByRole('listitem').map((li) => li.dataset.group);
    expect(groups.slice(0, 2)).toEqual(['Your team', 'Your team']);
    expect(groups[2]).toBe('');
    expect(items).toContain('Abe (Admin)');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('auto-picks a single team head and shows no tie note', async () => {
    const onChange = setup({ department: 'Tech' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('t'));
    expect(screen.queryByText(/heads\. Pick/)).toBeNull();
  });

  it('never offers a head filing for themselves as their own head', async () => {
    const onChange = setup({ id: 'g', department: 'Sales', sub_department: 'NGO' });
    // Grace's team now has one other head, so Shara is picked.
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('s'));
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).not.toContain('Grace (Sales / NGO)');
  });

  it('marks the caption required and shows an error line when asked', async () => {
    employeeService.getAllEmployees.mockResolvedValue(all);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HeadSelectField employee={{ department: 'Tech' }} value="t" onChange={vi.fn()} required error="Pick a Department Head." />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a Department Head.');
    expect(screen.getByText('Department Head').parentElement.textContent).toContain('*');
  });
});
