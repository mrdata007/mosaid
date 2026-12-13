import { createContext, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

const sample = 'c';
const sessionKey = 'mosaid:quote-direction';
export const CompactCredit = createContext(false);

// Only a deliberate preview link enters the study. Keep its document and list together in this tab.
export function useQuoteReview(quote: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const request = new URLSearchParams(location.search).get('direction');
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (quote && request === sample) {
      sessionStorage.setItem(sessionKey, sample);
    }
  }, [quote, request]);
  return {
    active: quote && !closed && (request ?? sessionStorage.getItem(sessionKey)) === sample,
    exit() {
      sessionStorage.removeItem(sessionKey);
      setClosed(true);
      if (request) {
        const p = new URLSearchParams(location.search);
        p.delete('direction');
        navigate({ search: p.toString() }, { replace: true, state: location.state });
      }
    },
  };
}
