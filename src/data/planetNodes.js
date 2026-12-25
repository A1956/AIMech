/**
 * 知识星球节点数据：10 个机械设计主领域 + 每领域 4 个细分节点。
 * 仅前端本地静态数据，不接数据库；供 KnowledgeGlobe3D 与详情面板共用。
 * 结构：
 *   id / label / summary / points[] / subs[]（细分知识点标签）/ group（学科群 key）
 */

/** 学科群分组：10 个主领域归入 3 群，用于 3 色区分与页面图例。 */
export const PLANET_GROUPS = {
  structure: { key: 'structure', label: '形态·结构·驱动', color: '#35d0ff' },
  sensing: { key: 'sensing', label: '感知·控制·能源', color: '#5b8cff' },
  verify: { key: 'verify', label: '材料·制造·应用', color: '#3fd6a8' },
}

/** 内核「AI 助教」香槟金主色。 */
export const PLANET_CORE = { color: '#f5c86b', label: 'AI 助教' }

/** 外围前沿科技行星：慢速公转 + 自转，带微光，部分带星环。 */
export const PLANET_ORBITS = [
  { id: 'agi', label: '通用智能 AGI', color: '#f0d9a0', radius: 2.4, y: 0.55, speed: 0.16, tilt: 0.28, size: 0.11, ring: true },
  { id: 'quantum', label: '量子计算', color: '#aebeff', radius: 2.7, y: -0.45, speed: -0.12, tilt: -0.4, size: 0.09, ring: false },
  { id: 'embodied', label: '具身智能', color: '#9fe8ff', radius: 2.55, y: -0.78, speed: 0.1, tilt: 0.5, size: 0.1, ring: false },
  { id: 'space', label: '深空探索', color: '#8fd0ff', radius: 2.9, y: 0.72, speed: -0.08, tilt: -0.18, size: 0.12, ring: true },
]

export const PLANET_DOMAINS = [
  {
    id: 'morphology',
    group: 'structure',
    label: '仿生形态设计',
    summary: '从生物外形与运动模式提炼结构特征，转译为可计算的机械形态。',
    points: ['生物构型观察与抽象', '形态-功能映射', '仿生形态参数化', '结构与比例校核'],
    subs: ['壁虎刚毛', '翠鸟喙形', '蜂窝拓扑', '鱼体流线'],
  },
  {
    id: 'mechanism',
    group: 'structure',
    label: '机械结构设计',
    summary: '构建承载与运动的核心机构，兼顾强度、精度与可靠性。',
    points: ['连杆机构', '齿轮与凸轮', '结构静/动力学', '公差与装配'],
    subs: ['四连杆', '行星轮系', '凸轮机构', '柔性铰链'],
  },
  {
    id: 'actuator',
    group: 'structure',
    label: '驱动与关节',
    summary: '为机构提供运动与力矩，覆盖电机选型与关节集成。',
    points: ['电机与减速器选型', '关节扭矩计算', '舵机/伺服控制', '驱动传动效率'],
    subs: ['直流减速电机', '步进与伺服', '谐波减速', '直线执行器'],
  },
  {
    id: 'sensing',
    group: 'sensing',
    label: '传感与感知',
    summary: '采集环境与自身状态，为控制决策提供可靠数据。',
    points: ['传感器选型', '信号调理', '姿态与位置估计', '多传感融合'],
    subs: ['IMU 惯性单元', '编码器', '力/触觉传感', '视觉感知'],
  },
  {
    id: 'control',
    group: 'sensing',
    label: '智能控制',
    summary: '用控制算法让机械系统按期望运动稳定、准确地运行。',
    points: ['PID 与运动控制', '轨迹规划', '状态空间与反馈', '自适应与智能控制'],
    subs: ['PID 调参', '前馈控制', 'ZMP 步态', '模型预测控制'],
  },
  {
    id: 'energy',
    group: 'sensing',
    label: '能源与动力',
    summary: '为系统提供续航与功率，平衡能量密度与安全。',
    points: ['电池与电源管理', '功率匹配', '能量回收', '续航估算'],
    subs: ['锂电模组', '超级电容', '无线充电', '能耗建模'],
  },
  {
    id: 'materials',
    group: 'verify',
    label: '新材料应用',
    summary: '选用轻质、高强度或功能材料，优化重量与寿命。',
    points: ['轻量化选材', '复合材料工艺', '表面处理', '疲劳与寿命'],
    subs: ['碳纤维', '铝合金', '工程塑料', '形状记忆合金'],
  },
  {
    id: 'manufacturing',
    group: 'verify',
    label: '数字制造',
    summary: '从数字模型到实物加工，打通设计与制造闭环。',
    points: ['3D 打印工艺', '数控加工', '增材与减材结合', '可制造性设计'],
    subs: ['FDM/SLA', 'CNC 铣削', '拓扑优化', '快速原型'],
  },
  {
    id: 'testing',
    group: 'verify',
    label: '实验与测试',
    summary: '通过台架与仿真验证性能，发现并修正设计缺陷。',
    points: ['台架测试', '运动学/动力学仿真', '耐久与可靠性', '数据采集分析'],
    subs: ['多体仿真', '有限元分析', '振动测试', '寿命试验'],
  },
  {
    id: 'application',
    group: 'verify',
    label: '应用场景',
    summary: '把仿生机械落地到真实行业与产品场景。',
    points: ['四足/人形机器人', '水下与飞行器', '医疗与康复', '工业自动化'],
    subs: ['四足机器人', '仿生飞行器', '外骨骼', '机械臂'],
  },
]

/** 主节点总数（用于球面分布与连线） */
export const PLANET_MAIN_COUNT = PLANET_DOMAINS.length
