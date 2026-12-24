import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { getRequest } from '@/api/client';

/**
 * #287: shared `?open=<id>` resolution for every Requests family view.
 * Notification deep links land on `/requests?open=<id>`; this fetches that
 * single request (backend GET /requests/{id}, `retry: false` so a bad link
 * fails fast like Tickets FE-07) and exposes a dismiss that clears the param.
 * Unknown/inaccessible ids surface `isError` — callers render a calm notice.
 */
export function useOpenRequest() {
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const query = useQuery({
    queryKey: ['request', openId],
    queryFn: () => getRequest(openId!),
    enabled: Boolean(openId),
    retry: false,
  });
  const dismiss = () => {
    const next = new URLSearchParams(params);
    next.delete('open');
    setParams(next, { replace: true });
  };
  return {
    openId,
    request: query.data ?? null,
    isPending: query.isPending,
    isError: query.isError,
    dismiss,
  };
}
