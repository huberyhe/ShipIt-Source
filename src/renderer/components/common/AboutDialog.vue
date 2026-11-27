<script setup lang="ts">
import { computed } from 'vue'
import { Rocket, ExternalLink } from 'lucide-vue-next'
import BaseDialog from './BaseDialog.vue'
import { useUiStore } from '../../stores/ui'

defineEmits<{ close: [] }>()

// 版本号硬绑定主进程 app.getVersion()（App 启动时已预取到 store），同步可用、无首帧空态
const uiStore = useUiStore()
const version = computed(() => uiStore.appVersion)
/** 打包注入的 build 号；未注入（开发态）时不显示，避免出现“build —” */
const buildNumber = computed(() => uiStore.appBuildNumber)

const features = [
  '多协议上传：SFTP / FTP / FTPS / FTPES / 本地目录',
  'Git 集成：未提交变更 / 提交历史 / 一键上传提交文件',
  '多目标管理：独立连接配置与目录映射'
]

/** 项目地址（仓库主页，含 releases / issues 入口）。区块标题已经说“项目地址”，行里不再重复标签 */
const projectUrl = 'https://github.com/huberyhe/ShipIt'

function openLink(url: string): void {
  void window.deployApi.openExternal(url)
}
</script>

<template>
  <BaseDialog title="关于 ShipIt" :icon="Rocket" width="440px" close-on-overlay @close="$emit('close')">
    <div class="about">
      <!-- 标题已在弹窗头部（关于 ShipIt），正文不再重复产品名：两个同名标题会让“当前在哪个层级”变模糊 -->
      <!-- 第一行：产品定位（正文里的“主角”，字号大于其余信息） -->
      <div class="tagline-line">
        <span class="tagline">开发者文件发布工具</span>
      </div>
      <!-- 第二行：版本号 + 入口同排（入口紧跟在版本号后面，不占另一行） -->
      <div class="version-line">
        <span class="version-wrap">
          版本 <code class="version-num">{{ version || '—' }}</code>
          <template v-if="buildNumber">
            <span class="sep" aria-hidden="true">·</span>
            <code class="version-num build-num">build{{ buildNumber }}</code>
          </template>
        </span>
        <!-- 外链给文字标签：纯图标（无文字/无 URL）用户看不出它是什么、去哪里 -->
        <button
          class="project-open"
          type="button"
          :title="projectUrl"
          :aria-label="`在浏览器中打开项目地址：${projectUrl}`"
          @click="openLink(projectUrl)"
        >
          <span class="project-open-text">项目主页</span>
          <ExternalLink class="project-open-icon" :size="12" />
        </button>
      </div>
      <p class="desc">将本地代码快速上传到多台服务器，并集成 Git 变更与提交历史查看，让发布与追溯一步到位。</p>

      <div class="features">
        <div v-for="f in features" :key="f" class="feature">
          <span class="dot"></span>{{ f }}
        </div>
      </div>

    </div>
  </BaseDialog>
</template>

<style scoped>
/*
 * 所有子元素共用同一条左边界（16px，与 BaseDialog 头部的 padding 一致）。
 * 此前每块各自 margin: 4/12px，左边缘分别是 16/20/28/28 —— 看起来就是"没对齐"。
 */
.about { padding: 16px; display: flex; flex-direction: column; }
/* 第一行：定位句用**标题字号**（设计系统 16-17px 档），它才是“这是什么”的主句 */
.tagline-line { display: block; }
.tagline { font-size: 16px; line-height: 1.4; color: var(--fg); font-weight: 600; }

/* 第二行：版本号/build + 入口，同行；入口紧跟版本号，不靠右。版本是诊断信息 → 小字号（11px 档） */
.version-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; row-gap: 4px; margin-top: 8px; font-size: 11px; color: var(--fg2); }
/* 版本号与 build 号之间要有间距：version-wrap 里是 inline 内容，靠 gap 分隔 */
.version-wrap { display: inline-flex; align-items: baseline; gap: 4px; white-space: nowrap; }  /* 4/8 网格：6px 曾被 audit 判为不在网格内 */
.version-num { font-family: 'Cascadia Code', 'Fira Code', Consolas, monospace; font-size: 11px; line-height: 1.2; color: var(--fg); }
.sep { color: var(--fg2); }

/* 描述与能力列表用**正文字号**（13px 主要正文档）：它们是”具体说了什么”的内容层 */
.desc { margin: 12px 0 0; font-size: 13px; color: var(--fg); line-height: 1.7; }

.features {
  margin-top: 12px; padding-top: 12px;
  border-top: 1px solid var(--bg3);
  display: flex; flex-direction: column; gap: 8px;
}

/*
 * 项目地址入口：文字 + 图标，紧跟在版本号后面（同一行）。
 *
 * 图标与文字的**对齐**只靠这里保证：文字用 line-height: 1（盒高 = 墨迹高），
 * 图标是 12×12 的方块且 display:block，两者再按 flex 中线对齐 → 墨迹中线天然重合，
 * 不需要再给图标补 top 偏移（补偏移会把“图标偏高”换成“图标偏低”）。
 */
.project-open {
  flex: 0 0 auto; align-self: center;
  display: inline-flex; align-items: center; gap: 4px;
  /* 4/8 网格 + 命中区≥20：6px 内边距与 2px 上下内边距都会被审计抓到 */
  padding: 4px 8px; min-height: 20px; border-radius: 4px;
  background: transparent; border: none;
  /* 入口跟版本行同档（11px）：它是这行的动作，不是另一块内容 */
  color: var(--accent-text); font-size: 11px;
  cursor: pointer;
}
.project-open:hover { background: var(--bg3); }
.project-open-text { line-height: 1; }
/*
 * 图标 12px 的墨迹只有 10px 高（文字 12px 的汉字墨迹 11px），两者盒高相等时
 * 上边对齐、下边差 1px → 看着“图标吊在上面”。下移 0.5px 让墨迹中线重合
 * （实测偏差从 0.5px 降到 0:1x 下这是能感知的临界值）。
 */
.project-open-icon { display: block; flex: 0 0 auto; transform: translateY(0.5px); }

/* 单行特性：圆点与文字按中线对齐（之前用固定 margin-top，字号一变就偏） */
.feature { display: flex; align-items: center; gap: 8px; font-size: 13px; line-height: 1.6; color: var(--fg); }
.dot { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }
</style>
