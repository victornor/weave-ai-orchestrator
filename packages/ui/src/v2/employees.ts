import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EmployeeView, Ticket } from '@weave-ai/shared';
import { api } from '../api/client';
import { useWs } from '../api/context';
import { qk } from '../api/keys';
export function useEmployees() {
  const ws = useWs();
  return useQuery({
    queryKey: ['w', ws, 'employees'],
    queryFn: () => api.ws<EmployeeView[]>(ws, '/employees'),
    refetchInterval: 10000,
  });
}
export function useEmployeeAction<T = unknown>() {
  const ws = useWs(),
    client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api.ws<T>(ws, '/employees/' + path, { method: 'POST', body }),
    onSettled: () => client.invalidateQueries({ queryKey: qk.workspace(ws) }),
  });
}
export function available(e: EmployeeView, project: string | null) {
  return (
    e.state === 'active' &&
    e.profile.tickets === 'implement' &&
    e.projectId === project &&
    e.status === 'active' &&
    !e.ticketId
  );
}
export function useImplement() {
  return useEmployeeAction<Ticket>();
}
