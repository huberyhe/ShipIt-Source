<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import { ChevronLeft } from 'lucide-vue-next'
// 类型唯一来源在 `types/context-menu.ts`：`.vue` 的导出纯 `tsc` 解析不了（TS2614）
import type { ContextMenuItem } from '../../types/context-menu'

export type { ContextMenuItem }




const props = defineProps<{
  x: number
  y: number
  items: ContextMenuItem[]
  /** 启用序号前缀 + 键快速选择（1-9/0/A-Z，仅作用于顶层可执行项，跳过分隔符/禁用项） */
  numberSelect?: boolean
  /** 菜单标题（如“选择要上传到的服务器”） */
  title?: string
}>()
/**
 * 菜单位置：先按鼠标点放，再在挂载后**夹取到视口内**。
 *
 * 之前直接把 clientX/clientY 当 left/top：菜单变长（Git 变更 8 项 = 209px）后，
 * 在窗口底部/右侧右键，菜单会有一半落到屏幕外，鼠标根本点不到。
 * 注意不能用 `overflow:auto` 兼顶（子菜单靠 `left:100%` 定位，父级 overflow 会把它裁掉）。
 */
const menuEl = ref<HTMLElement | null>(null)
// 初始位置直接取鼠标点（已渲染后会在 nextTick 里夹取到视口内）
const pos = ref<{ x: number; y: number }>({ x: props.x, y: props.y })

function clampToViewport(): void {
  const el = menuEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const margin = 8
  let left = props.x
  let top = props.y
  if (left + rect.width + margin > window.innerWidth) left = Math.max(margin, window.innerWidth - rect.width - margin)
  if (top + rect.height + margin > window.innerHeight) top = Math.max(margin, window.innerHeight - rect.height - margin)
  pos.value = { x: left, y: top }
}

const emit = defineEmits<{ close: [] }>()

/**
 * 菜单项激活（鼠标点击与键盘 Enter/Space 共用）：
 * - 有子菜单：展开/收起
 * - 禁用项：不响应
 * - 普通项：执行动作并关闭菜单
 * 抽出函数是为了让键盘与鼠标走同一条路径（此前只有 @click，键盘用户无法触发）。
 */
function onItemClick(item: ContextMenuItem): void {
  if (item.disabled) return
  if (item.children) {
    subMenu.value = subMenu.value === item.label ? null : item.label
    return
  }
  item.action?.()
  emit('close')
}

/**
 * 菜单内键盘导航：↑/↓ 在当前菜单内移动焦点，Home/End 到首尾，→ 展开子菜单。
 * （Esc 关闭已由 window 上的 onKeydown 统一处理；Enter/Space 激活在模板上）
 */
function onMenuItemKeydown(e: KeyboardEvent, item: ContextMenuItem): void {
  const current = e.currentTarget as HTMLElement | null
  if (!current) return
  const menu = current.closest('[role="menu"]') as HTMLElement | null
  if (!menu) return
  // 只取当前菜单的直接子项（子菜单项在 .ctx-sub 里，不在这一层）
  const entries = Array.from(menu.querySelectorAll<HTMLElement>(':scope > .ctx-item:not(.disabled)'))
  const idx = entries.indexOf(current)
  if (e.key === 'ArrowRight' && item.children) {
    e.preventDefault()
    subMenu.value = item.label
    return
  }
  let next: HTMLElement | undefined
  if (e.key === 'ArrowDown') next = entries[(idx + 1) % entries.length]
  else if (e.key === 'ArrowUp') next = entries[(idx - 1 + entries.length) % entries.length]
  else if (e.key === 'Home') next = entries[0]
  else if (e.key === 'End') next = entries[entries.length - 1]
  else return
  e.preventDefault()
  next?.focus()
  markHovered(menu, next)
}

/**
 * 把“当下这一项”的标记挪到 `el`（并清掉其它项的）——
 * 键盘导航与鼠标悬停共用同一套视觉，避免“焦点一项、悬停另一项”两个高亮同时存在。
 */
function markHovered(scope: HTMLElement | null | undefined, el: HTMLElement | null | undefined): void {
  if (!scope) return
  scope.querySelectorAll<HTMLElement>(':scope > .ctx-item.hovered').forEach((item) => item.classList.remove('hovered'))
  if (el) el.classList.add('hovered')
}

function onChildClick(child: ContextMenuItem): void {
  if (child.disabled) return
  child.action?.()
  emit('close')
}

const subMenu = ref<string | null>(null)

/** 选择键序列：1-9, 0, A-Z（最多 36 项，IDEA 风格） */
const SELECT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']

// 顶层可执行项（用于选择键映射与序号显示）
const selectableItems = computed(() => props.items.filter(i => i.label !== 'separator' && !i.disabled))
// 原始索引 -> 选择键字符
const numberMap = computed(() => {
  const m = new Map<number, string>()
  let n = 0
  props.items.forEach((item, i) => {
    if (item.label === 'separator' || item.disabled) return
    if (n < SELECT_KEYS.length) m.set(i, SELECT_KEYS[n])
    n++
  })
  return m
})

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
    return
  }
  if (!props.numberSelect) return
  if (e.ctrlKey || e.altKey || e.metaKey) return
  const key = e.key.toUpperCase()
  if (!SELECT_KEYS.includes(key)) return
  const item = selectableItems.value[SELECT_KEYS.indexOf(key)]
  if (item?.action) {
    e.preventDefault()
    e.stopImmediatePropagation()
    item.action()
    emit('close')
  }
}

// 点击外部关闭
function onDocClick() { emit('close') }

// 与其它已打开的菜单互斥：新菜单打开时通知旧菜单自我关闭
// （右键不会触发 document click，若不互斥会多个菜单层叠）
function closeSelf() { emit('close') }

/** 菜单打开前的焦点元素：关闭后要还回去（否则键盘用户会掉到 body） */
let prevActive: HTMLElement | null = null

onMounted(() => {
  prevActive = (document.activeElement as HTMLElement | null) ?? null
  // 先广播再注册监听，避免自己收到
  window.dispatchEvent(new CustomEvent('ctx-menu-open'))
  // 先夹取到视口内，再聚焦首项：否则菜单被裁掉时首项可能根本不在可视区
  nextTick(() => {
    clampToViewport()
    const first = document.querySelector<HTMLElement>('.ctx-menu > .ctx-item:not(.disabled)')
    first?.focus()
    // 首项用与悬停相同的标记：打开即“看到当前位置”，不另设焦点样式
    markHovered(first?.parentElement ?? null, first)
  })
  // 子菜单展开/内容变化会改变高度：重新夹取一次（keep the menu on screen）
  watch(
    () => props.items.length,
    () => nextTick(() => clampToViewport())
  )
  document.addEventListener('click', onDocClick)
  document.addEventListener('contextmenu', onDocClick)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('ctx-menu-open', closeSelf)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('contextmenu', onDocClick)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('ctx-menu-open', closeSelf)
  // 焦点还给触发元素：右键/键盘打开再关后，不应把焦点甩给 body
  // （元素可能已被整行重渲染，所以先确认它还在文档里）
  if (prevActive && document.contains(prevActive)) {
    prevActive.focus()
  }
  prevActive = null
})
</script>

<template>
  <Teleport to="body">
    <div ref="menuEl" class="ctx-menu" role="menu" :style="{ left: pos.x + 'px', top: pos.y + 'px' }" @click.stop>
      <div v-if="title" class="ctx-title">{{ title }}</div>
      <template v-for="(item, idx) in items" :key="idx">
        <div v-if="item.label === 'separator'" class="ctx-separator" role="separator" />
    <div
      v-else
      class="ctx-item"
      :title="item.title"
          role="menuitem"
          tabindex="0"
          :aria-haspopup="item.children ? 'menu' : undefined"
          :aria-disabled="item.disabled ? 'true' : undefined"
          :class="{ danger: item.danger, disabled: item.disabled, hasSub: !!item.children, highlight: item.highlight, checked: item.checked }"
          @click="onItemClick(item)"
          @keydown.enter.prevent="onItemClick(item)"
          @keydown.space.prevent="onItemClick(item)"
          @keydown="onMenuItemKeydown($event, item)"
          @mouseenter="(e) => { if (item.children) subMenu = item.label; markHovered((e.currentTarget as HTMLElement).parentElement, e.currentTarget as HTMLElement) }"
        >
          <component :is="item.icon" v-if="item.icon" :size="13" />
          <span class="ctx-main">
            <span v-if="numberSelect && numberMap.get(idx)" class="ctx-num-inline">{{ numberMap.get(idx) }}.</span>
            <span class="ctx-label">{{ item.label }}</span>
          </span>
          <span v-if="item.shortcut" class="ctx-shortcut">{{ item.shortcut }}</span>
          <ChevronLeft v-if="item.children" :size="12" class="ctx-sub-arrow" />
          <div v-if="item.children && subMenu === item.label" class="ctx-sub" role="menu">
            <template v-for="(child, ci) in item.children" :key="ci">
              <div v-if="child.label === 'separator'" class="ctx-separator" role="separator" />
              <div
                v-else
                class="ctx-item"
                role="menuitem"
                tabindex="0"
                :aria-disabled="child.disabled ? 'true' : undefined"
                :class="{ danger: child.danger, disabled: child.disabled }"
                @click="onChildClick(child)"
                @keydown.enter.prevent="onChildClick(child)"
                @keydown.space.prevent="onChildClick(child)"
                @keydown="onMenuItemKeydown($event, child)"
              >
                <component :is="child.icon" v-if="child.icon" :size="12" />
                <span class="ctx-label">{{ child.label }}</span>
              </div>
            </template>
          </div>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.ctx-menu {
  position: fixed; z-index: var(--z-menu);
  background: var(--bg3); border: 1px solid var(--border2);
  border-radius: 6px; padding: 4px 0;
  min-width: 160px; max-width: 420px;
  box-shadow: var(--shadow-float);
  /* 注意：这里**不能**加 overflow/max-height —— 子菜单是 `left: 100%` 定位的，
     父级一旦 overflow 非 visible，子菜单会被裁剪（菜单栏「最近打开的项目」「主题」会点不到）。
     菜单超出视口的问题应在定位时夹取，而不是靠滚动。 */
}
.ctx-title {
  padding: 4px 12px; margin: 4px;
  font-size: 12px; font-weight: 500; color: var(--fg);
  text-align: center; border-bottom: 1px solid var(--border);
}
.ctx-main { flex: 1; display: flex; align-items: center; gap: 4px; min-width: 0; }
.ctx-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ctx-num-inline { color: var(--fg); font-size: 11px; flex-shrink: 0; }
.ctx-check { color: var(--fg); flex-shrink: 0; }
/* 选中项（当前视图/主题）：左侧指示条 + 文字强调色，图标保持不变 */
.ctx-item.checked::before {
  content: ''; position: absolute; left: 0; top: 3px; bottom: 3px;
  width: 2px; background: var(--accent); border-radius: 0 4px 4px 0;
}
.ctx-item.checked .ctx-label { color: var(--accent-text); }
.ctx-item.highlight { background: var(--accent3); }
.ctx-separator { height: 1px; background: var(--border); margin: 4px 8px; }
.ctx-item {
  display: flex; align-items: center; gap: 8px;
  padding: 4px 12px; font-size: 12px;
  color: var(--fg); cursor: pointer; position: relative;
  transition: background 0.15s ease;
}
/*
 * 当前项 = 鼠标悬停项（唯一一套样式）。
 *
 * 不再区分“键盘焦点”与“鼠标悬停”：菜单打开时首项会被程序化聚焦，
 * 若焦点另给一套（底色 + 内描边），用户会同时看到“悬停项”和“焦点项”两个高亮，
 * 看起来像选中了两个。这里只保留 hover：键盘用方向键时同步把鼠标语义落到那一项
 * （见 `onMenuItemKeydown` 里的 `.hovered` 类切换），保证视觉上永远只有一项高亮。
 */
.ctx-item.hovered:not(.disabled),
.ctx-item:hover:not(.disabled) { background: var(--menu-current-bg); }
.ctx-item:focus { outline: none; }
/* 置灰项可 Tab 到达（保留 aria-disabled 读屏），但不沾染“当前项”的底色 */
.ctx-item.disabled:hover { background: transparent; }
/* 激活底色后 `--fg2` 的快捷键提示会掉到 AA 以下：在激活态跟随主文字色 */
.ctx-item.hovered .ctx-shortcut,
.ctx-item:hover .ctx-shortcut { color: inherit; }
/* 当前项（例如“当前主题”的 checked 项）文字也跟随主文字色：
   `--accent-text` 压在激活底色上只有 ~3.1:1，而激活底色本身已足够标示选中 */
.ctx-item.hovered .ctx-label,
.ctx-item:hover .ctx-label { color: inherit; }
/* 菜单项是 div（非 button），全局 button:active 兜底不到，需显式给按下反馈 */
.ctx-item:active:not(.disabled) { background: var(--accent2); }
.ctx-item.danger { color: var(--red); }
.ctx-item.danger:hover { background: var(--red-bg2); }
/*
 * 置灰项：**不能加 pointer-events: none** —— 那会让 title（“为什么置灰”）永远悬停不到，
 * 该行既不能说明原因也不可读屏。改为“可聚焦、可悬停、点击后无动作”：
 * onItemClick 已经对 disabled 提前 return，所以不会真的执行。
 * 悬停时不再给背景色，避免看起来可点。
 */
/*
 * 置灰项：用 `not-allowed` 光标做第二重信号 —— 只靠文字变灰（--fg2）
 * 在深色主题下与正常项差距很小，鼠标一上来就能看出“这里不可点”。
 * 保留 hover 以便 title（置灰原因）可读。
 */
/*
 * 置灰项（本行不支持的动作）：
 * - `cursor: help` 而不是 `not-allowed`：语义是“这行没有这个能力，但有原因可看”，
 *   而不是“你操作被拒绝”；配合保留的 hover + title（说明为什么不可用）。
 * - `opacity: .55` 让**静态扫视**也能分辨（只靠文字变灰实测仅有 ~2:1 色差，
 *   而文字自身对比度仍有 5:1，看起来依然“正常”）。
 */
.ctx-item.disabled { color: var(--fg2); cursor: help; opacity: 0.55; }
.ctx-item.disabled:hover { background: transparent; }
/* 置灰项的图标跟随文字一起变淡（避免图标比文字更醒目） */
.ctx-item.disabled .ctx-label,
.ctx-item.disabled .ctx-shortcut { color: inherit; }
.ctx-sub-arrow { margin: auto; transform: rotate(180deg); }
.ctx-shortcut { color: var(--fg2); font-size: 11px; flex-shrink: 0; }
.ctx-sub {
  position: absolute; left: 100%; top: -4px;
  background: var(--bg3); border: 1px solid var(--border2);
  border-radius: 6px; padding: 4px 0;
  min-width: 180px;
  box-shadow: var(--shadow-float);
}
</style>
