<template>
  <nav v-if="positions.length" class="question-navigation" aria-label="按用户提问跳转">
    <button
      type="button"
      aria-label="上一条提问"
      title="上一条提问"
      :disabled="previous === null"
      @click="jump(-1)"
    >
      ↑
    </button>
    <button
      type="button"
      aria-label="下一条提问"
      title="下一条提问"
      :disabled="next === null"
      @click="jump(1)"
    >
      ↓
    </button>
  </nav>
</template>
<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from 'vue'
import { questionTarget } from './questionNavigation'
const props = defineProps<{ container?: HTMLElement; context?: unknown }>()
const positions = ref<number[]>([]),
  top = ref(0),
  cursor = ref<number | null>(null)
let questions: HTMLElement[] = []
let frame = 0,
  highlightTimer: ReturnType<typeof setTimeout> | undefined
let cleanup: (() => void) | undefined
let moving = false
let highlighted: HTMLElement | undefined
const previous = computed(() => questionTarget(positions.value, top.value, -1, cursor.value))
const next = computed(() => questionTarget(positions.value, top.value, 1, cursor.value))
function measure() {
  frame = 0
  const el = props.container
  if (!el) return
  questions = Array.from(el.querySelectorAll<HTMLElement>('article.user'))
  const origin = el.getBoundingClientRect().top + el.clientTop
  positions.value = questions.map((q) =>
    Math.max(0, q.getBoundingClientRect().top - origin + el.scrollTop - 12)
  )
  top.value = el.scrollTop
  if (cursor.value !== null) {
    const target = Math.min(
      positions.value[cursor.value] ?? -100,
      el.scrollHeight - el.clientHeight
    )
    if (!moving && Math.abs(target - el.scrollTop) > 2) cursor.value = null
  }
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(measure)
}
function manual() {
  moving = false
  cursor.value = null
  schedule()
}
function settled() {
  moving = false
  schedule()
}
function clearHighlight() {
  highlighted?.classList.remove('question-target')
  highlighted = undefined
  clearTimeout(highlightTimer)
}
function jump(direction: -1 | 1) {
  const el = props.container
  if (!el) return
  measure()
  const target = questionTarget(positions.value, el.scrollTop, direction, cursor.value)
  if (target === null) return
  cursor.value = target
  clearHighlight()
  highlighted = questions[target]
  highlighted?.classList.add('question-target')
  highlightTimer = setTimeout(clearHighlight, 1400)
  moving = true
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollTo({ top: positions.value[target], behavior: reduced ? 'instant' : 'smooth' })
  // scrollend does not fire when the browser is already at a clamped endpoint.
  if (
    Math.abs(el.scrollTop - Math.min(positions.value[target], el.scrollHeight - el.clientHeight)) <
    2
  )
    moving = false
}
watch(
  () => [props.container, props.context],
  () => {
    cleanup?.()
    clearHighlight()
    cursor.value = null
    moving = false
    const el = props.container
    if (!el) return
    const resize = new ResizeObserver(schedule)
    resize.observe(el)
    if (el.firstElementChild) resize.observe(el.firstElementChild)
    const mutation = new MutationObserver(schedule)
    mutation.observe(el, { subtree: true, childList: true, characterData: true })
    el.addEventListener('scroll', schedule, { passive: true })
    el.addEventListener('scrollend', settled)
    el.addEventListener('wheel', manual, { passive: true })
    el.addEventListener('pointerdown', manual, { passive: true })
    el.addEventListener('keydown', manual)
    cleanup = () => {
      resize.disconnect()
      mutation.disconnect()
      el.removeEventListener('scroll', schedule)
      el.removeEventListener('scrollend', settled)
      el.removeEventListener('wheel', manual)
      el.removeEventListener('pointerdown', manual)
      el.removeEventListener('keydown', manual)
    }
    schedule()
  },
  { immediate: true, flush: 'post' }
)
onUnmounted(() => {
  cleanup?.()
  clearHighlight()
  cancelAnimationFrame(frame)
})
</script>
<style scoped>
.question-navigation {
  position: absolute;
  right: 18px;
  bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 2;
}
.question-navigation button {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid var(--el-border-color);
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-primary);
  font: 24px/1 sans-serif;
  cursor: pointer;
  box-shadow: 0 2px 8px #0005;
}
.question-navigation button:hover:not(:disabled),
.question-navigation button:focus-visible {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  outline: 2px solid var(--el-color-primary-light-5);
  outline-offset: 2px;
}
.question-navigation button:disabled {
  opacity: 0.35;
  cursor: default;
}
:global(.agent-sidebar .conversation article.question-target) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
  box-shadow: 0 0 12px var(--el-color-primary-light-7);
}
</style>
