/**
 * Git 变更列表 → 目录树（纯函数，便于单测）。
 *
 * `prefix` 用于**仓库分组**：按「仓库内相对路径」分层（否则仓库行下面会又出现一层同名目录），
 * 但节点 `path` 必须始终是**项目相对全路径** —— 上传与「定位到文件树」都靠它拼绝对路径。
 *
 * 曾经这里的目录节点误用了剥掉前缀的 `currentPath`，导致多仓库/子仓库项目里
 * **文件能定位、目录定位失败**（少一段仓库前缀）。这个函数的存在就是为了守住这条口径。
 */
import type { ChangeTreeNode } from '../types/git'
import { statusClassOf, statusShort } from './change-status'

export interface ChangeLike {
  relativePath: string
  status: string
}

export function buildChangeTree(changes: ChangeLike[], prefix = ''): ChangeTreeNode[] {
  const root: ChangeTreeNode[] = []
  const dirMap = new Map<string, ChangeTreeNode>()
  const head = prefix === '' ? '' : `${prefix}/`

  const sorted = [...changes].sort((a, b) => a.relativePath.localeCompare(b.relativePath))

  for (const change of sorted) {
    const full = change.relativePath.replace(/\\/g, '/')
    const sub = head && full.startsWith(head) ? full.slice(head.length) : full
    const parts = sub.split('/')
    let currentLevel = root
    let currentPath = ''

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      currentPath = currentPath ? `${currentPath}/${part}` : part
      const isLast = i === parts.length - 1

      if (isLast) {
        currentLevel.push({
          name: part,
          // 文件：项目相对全路径
          path: full,
          isDirectory: false,
          children: [],
          change: {
            status: change.status,
            label: statusShort(change.status),
            cssClass: statusClassOf(change.status)
          }
        })
      } else {
        // 目录：同样必须是项目相对全路径（head + currentPath），不能只用 currentPath
        const dirPath = head ? `${head}${currentPath}` : currentPath
        let dir = dirMap.get(dirPath)
        if (!dir) {
          dir = {
            name: part,
            path: dirPath,
            isDirectory: true,
            children: [],
            change: null
          }
          currentLevel.push(dir)
          dirMap.set(dirPath, dir)
        }
        currentLevel = dir.children
      }
    }
  }

  const sortNodes = (nodes: ChangeTreeNode[]): void => {
    nodes.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const node of nodes) if (node.children.length) sortNodes(node.children)
  }
  sortNodes(root)
  return root
}