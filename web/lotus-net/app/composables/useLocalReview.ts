export function useLocalReview() {
  const local = ref(false)
  onMounted(() => { local.value = location.origin === 'http://127.0.0.1:4178' })
  return local
}
