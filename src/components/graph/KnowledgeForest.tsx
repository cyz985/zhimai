import type { CSSProperties, KeyboardEvent } from 'react'
import { MASTERY_BAND_HEX, isUnassessed, masteryBand } from '../../lib/constants'
import type { KnowledgePointNode } from '../../lib/types'

const TREE_WIDTH = 350
const TREE_HEIGHT = 540
const TREE_CENTER = TREE_WIDTH / 2
const MAX_LABEL_CHARS = 10

const LEAF_POSITIONS = [
  { x: 0, y: 128, rotation: -6 },
  { x: -74, y: 148, rotation: -30 },
  { x: 76, y: 156, rotation: 26 },
  { x: -26, y: 188, rotation: 8 },
  { x: 50, y: 202, rotation: 30 },
  { x: -104, y: 204, rotation: -46 },
  { x: 104, y: 210, rotation: 44 },
  { x: 4, y: 236, rotation: -4 },
] as const

const TREE_PLACEMENTS = [
  { x: -10, y: 42, scale: 0.9 },
  { x: 10, y: 0, scale: 1 },
  { x: -4, y: 54, scale: 0.88 },
  { x: 8, y: 20, scale: 0.96 },
] as const

/** 参考绘本画风的水彩树配色：树冠由蓝绿阴影→深绿→中绿→嫩黄绿分层，树干深蓝灰带木纹。 */
const TREE_PALETTES = [
  { light: '#D6E98D', mid: '#9ECD6C', deep: '#5FA05D', shade: '#5FA49F', trunk: '#4C5B68', trunkLine: '#2C3740', accent: '#EAF3C6' },
  { light: '#CDE785', mid: '#95C966', deep: '#589758', shade: '#5A9E9A', trunk: '#505F6C', trunkLine: '#2F3A44', accent: '#E7F0C1' },
  { light: '#DEEE96', mid: '#A8D372', deep: '#67A662', shade: '#68AAA5', trunk: '#485764', trunkLine: '#29343E', accent: '#EFF6D0' },
] as const

/** 圆润的云朵团轮廓模板（圆滑波浪边），按 seed 选一个并做缩放旋转。 */
const CLOUD_PATHS = [
  'M -46 2 C -50 -14 -34 -30 -16 -26 C -8 -40 14 -40 22 -26 C 40 -28 50 -10 42 4 C 52 18 36 34 18 28 C 4 38 -16 36 -22 26 C -40 30 -50 16 -46 2 Z',
  'M -34 0 C -38 -12 -24 -24 -8 -22 C 0 -32 18 -30 24 -18 C 36 -16 38 0 30 10 C 34 22 18 32 6 26 C -8 32 -24 24 -24 12 C -34 10 -38 4 -34 0 Z',
  'M -40 0 C -44 -12 -30 -22 -16 -20 C -6 -30 14 -28 20 -16 C 34 -18 42 -6 36 4 C 42 16 28 26 14 22 C 2 30 -18 28 -24 18 C -36 20 -44 12 -40 0 Z',
] as const

/** 树冠分层：从外向内、从下到上依次叠 shade/deep/mid/light，颜色越来越嫩。 */
const CANOPY_LAYERS = [
  { tone: 'shade', cx: 0, cy: 204, rx: 108, ry: 56, n: 18, min: 0.82, max: 1.14 },
  { tone: 'deep', cx: 0, cy: 192, rx: 98, ry: 54, n: 18, min: 0.76, max: 1.04 },
  { tone: 'mid', cx: -4, cy: 174, rx: 88, ry: 51, n: 17, min: 0.68, max: 0.94 },
  { tone: 'light', cx: -8, cy: 152, rx: 72, ry: 43, n: 16, min: 0.56, max: 0.82 },
] as const

/** 底衬云带：加大加密，横向铺满分叉区域，确保树冠完整盖住最上面的分叉，不露枝头。 */
const CANOPY_BASE = [
  { x: -66, y: 236, s: 1.18 }, { x: -22, y: 238, s: 1.26 },
  { x: 22, y: 238, s: 1.26 }, { x: 66, y: 236, s: 1.18 },
  { x: -44, y: 222, s: 1.12 }, { x: 0, y: 224, s: 1.2 },
  { x: 44, y: 222, s: 1.12 }, { x: 0, y: 252, s: 1.06 },
] as const

function canopyHash(seed: number): number {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return value - Math.floor(value)
}

interface LeafPosition {
  point: KnowledgePointNode
  x: number
  y: number
  rotation: number
}

interface SubjectGroup {
  subject: string
  points: KnowledgePointNode[]
}

interface RelationLink {
  id: string
  from: LeafPosition
  to: LeafPosition
  kind: 'prerequisite' | 'related'
}

interface KnowledgeForestProps {
  points: KnowledgePointNode[]
  selectedId: number | null
  onSelect: (point: KnowledgePointNode) => void
}

function shortenName(name: string): string {
  return name.length > MAX_LABEL_CHARS ? `${name.slice(0, MAX_LABEL_CHARS)}…` : name
}

function groupBySubject(points: KnowledgePointNode[]): SubjectGroup[] {
  const groups = new Map<string, KnowledgePointNode[]>()
  for (const point of points) {
    const existing = groups.get(point.subject)
    if (existing) existing.push(point)
    else groups.set(point.subject, [point])
  }
  return Array.from(groups, ([subject, subjectPoints]) => ({ subject, points: subjectPoints }))
}

function treePlacement(index: number) {
  return TREE_PLACEMENTS[index % TREE_PLACEMENTS.length] ?? { x: 0, y: 0, scale: 1 }
}

function leafPosition(point: KnowledgePointNode, index: number, total: number): LeafPosition {
  const fixed = LEAF_POSITIONS[index]
  if (fixed) return { point, ...fixed }

  // 超过建议的 8 片时仍完整展示真实数据，沿树冠外圈继续排布。
  const extraTotal = total - LEAF_POSITIONS.length
  const extraIndex = index - LEAF_POSITIONS.length
  const angle = -Math.PI / 2 + (Math.PI * 2 * extraIndex) / extraTotal
  return {
    point,
    x: Math.cos(angle) * 122,
    y: 182 + Math.sin(angle) * 84,
    rotation: (angle * 180) / Math.PI + 90,
  }
}

function pairKey(firstId: number, secondId: number): string {
  return `${Math.min(firstId, secondId)}-${Math.max(firstId, secondId)}`
}

/** 只画数据中明确存在的前置与相邻关系，不为独立知识点补任何枝线。 */
function findRelations(points: KnowledgePointNode[], placed: Map<number, LeafPosition>): RelationLink[] {
  const seen = new Set<string>()
  const relations: RelationLink[] = []

  for (const point of points) {
    if (point.prerequisiteId === null) continue
    const from = placed.get(point.prerequisiteId)
    const to = placed.get(point.id)
    if (!from || !to) continue
    seen.add(pairKey(point.id, point.prerequisiteId))
    relations.push({ id: `prerequisite-${point.id}`, from, to, kind: 'prerequisite' })
  }

  for (const point of points) {
    const from = placed.get(point.id)
    if (!from) continue
    for (const relatedId of point.relatedIds) {
      const to = placed.get(relatedId)
      if (!to) continue
      const key = pairKey(point.id, relatedId)
      if (seen.has(key)) continue
      seen.add(key)
      relations.push({ id: `related-${key}`, from, to, kind: 'related' })
    }
  }
  return relations
}

/** 一团蓬松的水彩云朵 + 点缀的白色小花与手绘旋涡纹，还原绘本里树叶的画法。 */
function CanopyPuff({
  x, y, rotation, scale, color, accent, flower, swirl,
}: {
  x: number
  y: number
  rotation: number
  scale: number
  color: string
  accent: string
  flower: boolean
  swirl: boolean
}) {
  const shape = CLOUD_PATHS[Math.abs(Math.round(rotation)) % CLOUD_PATHS.length] ?? CLOUD_PATHS[0]
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotation * 0.3}) scale(${scale})`}>
      <path d={shape} fill={color} fillOpacity="0.9" />
      {/* 云团内部一块更浅的色斑，做出水彩浓淡 */}
      <ellipse cx="-8" cy="-8" rx="16" ry="11" fill={accent} fillOpacity="0.28" />
      {/* 白色小花：中心一点淡黄 */}
      {flower ? (
        <g>
          <circle cx="7" cy="-5" r="3.4" fill="#FFFDF5" fillOpacity="0.95" />
          <circle cx="7" cy="-5" r="1.2" fill="#F4D98A" />
          <circle cx="-13" cy="6" r="2.6" fill="#FFFDF5" fillOpacity="0.85" />
        </g>
      ) : null}
      {/* 手绘旋涡小笔触 */}
      {swirl ? (
        <path
          d="M -6 8 c 4 -6 12 -4 10 2 c -2 5 -10 3 -8 -2 c 1 -3 6 -2 6 1"
          fill="none"
          stroke={accent}
          strokeOpacity="0.7"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ) : null}
    </g>
  )
}

/** 纯 SVG 绘本风水彩树：树冠由分层的蓬松云朵团叠成，树干深蓝灰带手绘木纹，不依赖任何位图。 */
function WatercolorTree({ variantIndex }: { variantIndex: number }) {
  const palette = TREE_PALETTES[variantIndex % TREE_PALETTES.length] ?? TREE_PALETTES[0]
  const toneColor = (tone: string) =>
    tone === 'light' ? palette.light : tone === 'mid' ? palette.mid : tone === 'deep' ? palette.deep : palette.shade

  const puffs = CANOPY_LAYERS.flatMap((layer, layerIndex) =>
    Array.from({ length: layer.n }, (_, puffIndex) => {
      const seed = variantIndex * 211 + layerIndex * 31 + puffIndex * 5.3
      const angle = canopyHash(seed) * Math.PI * 2
      const radius = Math.sqrt(canopyHash(seed + 1))
      const x = layer.cx + Math.cos(angle) * radius * layer.rx
      const y = layer.cy + Math.sin(angle) * radius * layer.ry
      const rotation = canopyHash(seed + 2) * 360
      const scale = layer.min + canopyHash(seed + 3) * (layer.max - layer.min)
      const flower = canopyHash(seed + 4) > 0.58
      const swirl = canopyHash(seed + 5) > 0.62
      return { x, y, rotation, scale, tone: layer.tone, flower, swirl, key: `${layerIndex}-${puffIndex}` }
    }),
  )

  return (
    <g className="forest-tree-art" aria-hidden="true">
      <ellipse cx="0" cy="440" rx="118" ry="20" fill="url(#ground-shadow)" />

      {/* 树根旁的草地：几簇浅绿草丘 + 小白点 */}
      <g>
        <ellipse cx="0" cy="444" rx="72" ry="12" fill={palette.mid} fillOpacity="0.5" />
        <ellipse cx="-46" cy="446" rx="26" ry="8" fill={palette.mid} fillOpacity="0.42" />
        <ellipse cx="48" cy="446" rx="28" ry="8" fill={palette.mid} fillOpacity="0.42" />
        <g fill="#FFFDF5" fillOpacity="0.9">
          <circle cx="-40" cy="443" r="2" /><circle cx="-24" cy="447" r="1.6" />
          <circle cx="30" cy="445" r="2" /><circle cx="52" cy="444" r="1.7" />
          <circle cx="12" cy="448" r="1.5" />
        </g>
      </g>

      {/* 树干：深蓝灰、粗壮锥形、底部张开、向上分叉 */}
      <g fill={palette.trunk} stroke={palette.trunkLine} strokeWidth="1" strokeLinejoin="round">
        <path d="M -34 444 C -28 418 -20 392 -17 358 C -15 330 -13 308 -11 288 L 12 288 C 14 310 16 334 18 360 C 21 394 28 420 34 444 C 16 450 -16 450 -34 444 Z" />
        {/* 根部：平缓贴地散开，不向上翘起 */}
        <path d="M -20 447 C -30 447 -40 447 -48 449 C -40 452 -30 452 -22 450 Z" />
        <path d="M 18 447 C 28 447 38 447 46 449 C 38 452 28 452 20 450 Z" />
        {/* 分叉枝 */}
        <path d="M -9 300 C -22 280 -38 262 -56 248 C -40 254 -22 268 -6 288 Z" />
        <path d="M 8 296 C 22 274 38 258 54 246 C 38 254 20 268 6 286 Z" />
        <path d="M -3 288 C -8 266 -14 248 -22 232 C -12 246 -4 266 1 286 Z" />
      </g>
      {/* 木纹：沿干的深色手绘曲线，弯弯曲曲像树皮裂纹 */}
      <g fill="none" stroke={palette.trunkLine} strokeLinecap="round" opacity="0.85">
        {/* 主干粗纹 */}
        <path d="M -14 440 C -19 404 -13 372 -9 338 C -7 318 -8 302 -7 290" strokeWidth="2.6" />
        <path d="M -4 442 C -9 406 -4 370 -2 336 C -1 314 -2 298 -1 290" strokeWidth="2.2" />
        <path d="M 6 442 C 3 406 7 372 8 338 C 9 316 8 300 9 290" strokeWidth="2.4" />
        <path d="M 16 440 C 19 406 15 374 13 340 C 12 318 13 302 13 290" strokeWidth="2.2" />
        {/* 纵向细纹：交错蜿蜒，营造树皮层次 */}
        <path d="M -20 430 C -15 412 -18 392 -14 372 C -12 358 -15 344 -12 330" strokeWidth="1.5" opacity="0.7" />
        <path d="M -9 420 C -6 402 -10 384 -6 366 C -4 352 -7 338 -4 322" strokeWidth="1.4" opacity="0.65" />
        <path d="M 2 424 C 6 406 1 388 5 370 C 7 356 4 342 7 326" strokeWidth="1.5" opacity="0.7" />
        <path d="M 12 418 C 9 400 13 382 10 364 C 8 350 11 336 9 320" strokeWidth="1.4" opacity="0.65" />
        <path d="M 21 428 C 17 410 20 392 17 374 C 15 360 18 344 15 330" strokeWidth="1.5" opacity="0.7" />
        <path d="M -24 398 C -20 382 -23 366 -19 350 C -17 338 -20 326 -17 314" strokeWidth="1.2" opacity="0.6" />
        <path d="M -1 396 C 3 380 0 364 4 348 C 6 336 3 324 6 312" strokeWidth="1.2" opacity="0.6" />
        <path d="M 24 402 C 20 386 23 370 19 354" strokeWidth="1.2" opacity="0.6" />
        {/* 横向短裂纹：树皮的横向节理 */}
        <path d="M -13 372 C -8 369 -3 371 1 368" strokeWidth="1.2" opacity="0.5" />
        <path d="M -5 336 C -1 333 4 335 9 332" strokeWidth="1.1" opacity="0.48" />
        <path d="M -16 400 C -11 397 -6 399 -2 396" strokeWidth="1.1" opacity="0.48" />
        <path d="M 2 358 C 7 355 12 357 17 354" strokeWidth="1.1" opacity="0.48" />
        <path d="M -18 414 C -13 411 -8 413 -4 410" strokeWidth="1" opacity="0.45" />
        {/* 两个小节疤 */}
        <ellipse cx="-6" cy="352" rx="2.4" ry="3.6" strokeWidth="1.1" opacity="0.5" transform="rotate(-8 -6 352)" />
        <ellipse cx="11" cy="388" rx="2" ry="3" strokeWidth="1" opacity="0.45" transform="rotate(9 11 388)" />
        {/* 分枝上的纹路 */}
        <path d="M -12 292 C -24 274 -38 258 -50 248" strokeWidth="1.4" opacity="0.75" />
        <path d="M 10 288 C 22 270 36 256 48 246" strokeWidth="1.4" opacity="0.75" />
        <path d="M -6 284 C -12 266 -16 252 -20 238" strokeWidth="1.1" opacity="0.6" />
        <path d="M 4 282 C 14 266 22 254 30 242" strokeWidth="1.1" opacity="0.6" />
      </g>

      {/* 实色底衬：先把树干分叉区域完全盖住，云团再叠上去融入树冠，确保不露枝尖 */}
      <path
        d="M -80 244 C -86 214 -60 196 -36 202 C -18 188 12 188 30 202 C 56 196 82 214 78 244 C 60 266 -60 266 -80 244 Z"
        fill={palette.shade}
        fillOpacity="0.97"
      />

      {/* 底衬云带：先盖住分叉顶端，保证树冠连续无缺口 */}
      {CANOPY_BASE.map((base, index) => {
        const shape = CLOUD_PATHS[index % CLOUD_PATHS.length] ?? CLOUD_PATHS[0]
        return (
          <g key={`base-${index}`} transform={`translate(${base.x} ${base.y}) scale(${base.s})`}>
            <path d={shape} fill={palette.deep} fillOpacity="0.92" />
            <ellipse cx="-8" cy="-8" rx="16" ry="11" fill={palette.accent} fillOpacity="0.24" />
          </g>
        )
      })}

      {/* 树冠：分层的蓬松云朵团，从外到内颜色越来越嫩 */}
      {puffs.map((puff) => (
        <CanopyPuff
          key={puff.key}
          x={puff.x}
          y={puff.y}
          rotation={puff.rotation}
          scale={puff.scale}
          color={toneColor(puff.tone)}
          accent={palette.accent}
          flower={puff.flower}
          swirl={puff.swirl}
        />
      ))}
    </g>
  )
}

export default function KnowledgeForest({ points, selectedId, onSelect }: KnowledgeForestProps) {
  const groups = groupBySubject(points)
  const forestWidth = Math.max(groups.length, 1) * TREE_WIDTH
  const minimumWidth = groups.length <= 1 ? TREE_WIDTH : groups.length === 2 ? 700 : 1000
  const placed = new Map<number, LeafPosition>()

  groups.forEach((group, groupIndex) => {
    const placement = treePlacement(groupIndex)
    group.points.forEach((point, pointIndex) => {
      const leaf = leafPosition(point, pointIndex, group.points.length)
      placed.set(point.id, {
        ...leaf,
        x: groupIndex * TREE_WIDTH + TREE_CENTER + placement.x + leaf.x * placement.scale,
        y: placement.y + leaf.y * placement.scale,
      })
    })
  })
  const relations = findRelations(points, placed)

  const handleKeyDown = (event: KeyboardEvent<SVGGElement>, point: KnowledgePointNode) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onSelect(point)
  }

  return (
    <div className="forest-scroll" aria-label="按学科分组的知识森林">
      {/* 手机端的横滑对齐点：每棵树一个，桌面端隐藏（display: none） */}
      {groups.map((group, index) => (
        <div
          key={`snap-${group.subject}`}
          className="forest-snap"
          style={{ left: `calc(${index * 90}vw + 12px)` }}
          aria-hidden="true"
        />
      ))}
      <svg
        viewBox={`0 0 ${forestWidth} ${TREE_HEIGHT}`}
        width={forestWidth}
        style={
          {
            width: `clamp(${minimumWidth}px, 100%, ${forestWidth}px)`,
            '--tree-count': groups.length,
          } as CSSProperties
        }
        className="forest-svg relative z-[1] mx-auto block h-auto max-w-none"
        role="group"
        aria-label={`知识森林，共 ${groups.length} 个学科、${points.length} 个知识点`}
      >
        <defs>
          <radialGradient id="ground-shadow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#7E9271" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#7E9271" stopOpacity="0" />
          </radialGradient>
          <marker id="forest-relation-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0L8 4L0 8Z" className="fill-forest" opacity="0.72" />
          </marker>
        </defs>

        {groups.map((group, groupIndex) => {
          const placement = treePlacement(groupIndex)
          const center = groupIndex * TREE_WIDTH + TREE_CENTER + placement.x
          return (
            <g
              key={group.subject}
              transform={`translate(${center} ${placement.y}) scale(${placement.scale})`}
            >
              <WatercolorTree variantIndex={groupIndex} />
            </g>
          )
        })}

        {relations.map((relation) => {
          const middleX = (relation.from.x + relation.to.x) / 2
          const controlY = Math.min(relation.from.y, relation.to.y) - 54
          const prerequisite = relation.kind === 'prerequisite'
          return (
            <path
              key={relation.id}
              d={`M ${relation.from.x} ${relation.from.y} Q ${middleX} ${controlY}, ${relation.to.x} ${relation.to.y}`}
              fill="none"
              className={`forest-relation-link ${prerequisite ? 'text-forest' : 'text-moss'}`}
              stroke="currentColor"
              strokeWidth={prerequisite ? 1.9 : 1.8}
              strokeDasharray={prerequisite ? undefined : '5 7'}
              strokeLinecap="round"
              strokeOpacity="0.76"
              markerEnd={prerequisite ? 'url(#forest-relation-arrow)' : undefined}
            >
              <title>{prerequisite
                ? `${relation.from.point.name} 是 ${relation.to.point.name} 的前置知识点`
                : `${relation.from.point.name} 与 ${relation.to.point.name} 存在已确认关联`}</title>
            </path>
          )
        })}

        {groups.map((group, groupIndex) => {
          const placement = treePlacement(groupIndex)
          const center = groupIndex * TREE_WIDTH + TREE_CENTER + placement.x
          return (
            <g
              key={`leaves-${group.subject}`}
              transform={`translate(${center} ${placement.y}) scale(${placement.scale})`}
            >
              {group.points.map((point, index) => {
                const leaf = leafPosition(point, index, group.points.length)
                const unassessed = isUnassessed(point.mastery)
                const band = masteryBand(point.mastery)
                const selected = selectedId === point.id
                // 最外侧叶片的标签向树心回缩，避免长名称被画布边缘裁掉
                const labelShift = leaf.x < -96 ? 14 : leaf.x > 96 ? -14 : 0
                return (
                  <g
                    key={point.id}
                    transform={`translate(${leaf.x} ${leaf.y})`}
                    className="forest-leaf-node"
                    role="button"
                    tabIndex={0}
                    aria-label={`${point.name}，点击打开养护单`}
                    onClick={() => onSelect(point)}
                    onKeyDown={(event) => handleKeyDown(event, point)}
                  >
                    <title>{`${point.name}｜错题 ${point.mistakesCount} 道`}</title>
                    {/* 知识点 = 树上长的一点白色小花，靠呼吸动效提示可点，颜色融入树冠 */}
                    <g className="forest-leaf" style={{ animationDelay: `${index * 70 + groupIndex * 110}ms` }}>
                      <g className={`knowledge-bloom ${selected ? 'is-selected' : ''}`} style={{ animationDelay: `${index * -430}ms` }}>
                        <circle r="15" fill="#FFFDF5" fillOpacity="0.18" />
                        <circle r="9.5" fill="#FFFDF5" fillOpacity="0.96" />
                        <circle r="3.4" fill={unassessed ? '#F4D98A' : MASTERY_BAND_HEX[band]} className="knowledge-spark" style={{ animationDelay: `${index * -670 - groupIndex * 210}ms` }} />
                        <circle cx="-3.5" cy="-3.5" r="2.4" fill="#FFFFFF" fillOpacity="0.9" />
                      </g>
                    </g>
                    <text x={labelShift} y="26" textAnchor="middle" className="forest-leaf-label">
                      {shortenName(point.name)}
                    </text>
                  </g>
                )
              })}
              <text x="0" y="474" textAnchor="middle" className="forest-subject-label">
                {group.subject}
              </text>
              <text x="0" y="491" textAnchor="middle" className="forest-count-label">
                {group.points.length} 片知识叶
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
