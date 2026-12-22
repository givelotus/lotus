export function useLocalReview() {
  const config = useRuntimeConfig()
  const local = ref(false)
  onMounted(() => {
    local.value = !!config.public.reviewOrigin && location.origin === config.public.reviewOrigin
  })
  return local
}
