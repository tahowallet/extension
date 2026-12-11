import { QueryClient } from "@tanstack/react-query"

/** Holds what the UI fetches from the background outside the redux store. */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: Infinity, retry: 1, refetchOnWindowFocus: false },
  },
})

export default queryClient
