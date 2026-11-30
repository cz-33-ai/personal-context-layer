# Personal Context Architecture & Personal AI

从 Capture、Memory、User State 到 Context Assembly、Proactive Intelligence 与 Action



## 1. 核心 Thesis：Personal AI 不是“带记忆的 Chatbot”

我们讨论的核心不是如何给 LLM 接一个更大的向量数据库，而是如何建立一个长期、动态、可追溯的 Personal Context Layer（个人上下文层）。这个系统需要持续感知用户经历，理解新信息如何改变用户当前状态，并在正确的时间把最少但足够的 Context 交给 Agent。

Memory tells the system what happened. User State tells it what matters now.

因此，一个成熟的 Personal AI 不应该每次都从全部历史记录中重新“猜”用户是谁。它应该维护一个不断演化的 Current User State（当前用户状态），默认依赖这个 State 进行推理；只有当任务需要证据、细节或时间背景时，才回到 Long-term Memory（长期记忆）检索。

## 2. 总体架构

```text
CAPTURE
  ↓
Experience / Event Stream
  ↓
UNDERSTAND
Entities · Events · Intent · Preferences · Relationships
  ↓
MEMORY
Episodic · Semantic · Prospective
  ↓
STATE UPDATE
Current User State  ←  State Transitions
  ↓
CONTEXT ASSEMBLY
Current Situation + User State + Selective Memory Retrieval
  ↓
REASON
Agent / Models
  ↓
SURFACE / ACT
Response · Proactive Surfacing · Action
  ↘
  New Events → State evolves
```



这不是一条单向的数据流水线，而是一个闭环系统。每次新的交互、行为或外部事件都会成为新 Evidence（证据），推动 Memory 和 User State 继续演化。

## 3. Capture：不是 Recording，而是 Information Preservation

Capture（捕获）的目标不是保存一段“好听的录音”，而是尽可能保留构建 Context 所需要的信息。对语音场景来说，真正重要的问题是：说了什么、谁说的、什么时候说、是否属于当前对话、信息可信度如何，以及是否还有足够的原始线索供未来模型重新解释。

Capture = Acoustic Sensing + Spatial Sensing + Signal Preservation

| AI Need | Capture 应保留的信号 |
| --- | --- |
| What was said | 可理解语音、时间对齐、ASR confidence |
| Who said it | speaker-separable signal、wearer/non-wearer、speaker turns |
| Is it relevant | conversation membership、source relevance、background/media distinction |
| When | 高质量 timestamp、segment alignment |
| How it was said | prosody、urgency、hesitation 等非文本线索（按隐私和场景选择） |
| Can we trust it | signal quality、ASR/speaker confidence、provenance pointer |



对于 AI owner 来说，关键不是指定具体麦克风型号，而是定义 Capture Contract：上游必须交付什么信息，下游才能可靠地做理解、归因和记忆。

## 4. Understand：把 Signal 变成 Context Event

Understand（理解层）负责把 Capture 输出转化为结构化 ContextEvent（上下文事件）。它不是只做 transcript，而是同时提取实体、事件、意图、承诺、关系和置信度。

```text
ContextEvent {
  timestamp / duration
  source / participants
  transcript / speaker turns
  entities / topics
  facts / decisions
  commitments / intentions
  preferences / relationship signals
  confidence / provenance
}
```



这个抽象非常关键：Personal Context 的基本单位不应该只是 Audio File 或 Transcript，而应该是“一个带参与者、时间、语义和来源的事件”。

## 5. Memory：三类长期记忆

### 5.1 Episodic Memory（情景记忆）

回答“发生过什么”。例如：某天与 David 开会、谁说了什么、做了什么决定。它应尽量忠实保留事件和 Provenance（来源可追溯性）。

### 5.2 Semantic Memory（语义记忆）

回答“长期来看什么是真的”。例如人物关系、稳定偏好、长期事实、项目结构。它不是简单追加，而需要 Memory Consolidation（记忆整合）：新证据可能确认、修改、冲突或让旧事实失效。

### 5.3 Prospective Memory（前瞻记忆）

回答“未来有什么需要发生”。例如承诺、截止时间、等待事项、目标和未闭环任务。这类 Memory 是 Personal AI 从“记忆系统”走向 Agent 的关键桥梁。

## 6. User State：对“现在的我”的最小动态模型

User State（用户状态）不是 Memory 的同义词。Memory 倾向于保存历史，State 则是对当前现实的估计：此刻我是谁、正在做什么、关心什么、哪些事情尚未解决、哪些关系或目标最近发生了变化。

User State should be minimal, dynamic, confidence-aware and intentionally lossy.

这里的 lossy（有损）是优点而不是缺陷。State 的目标不是忠实重放历史，而是把大量经历压缩成当前决策真正需要的最少信息。需要细节时，再沿着 source pointer 回到 Memory。

| State Category | 示例 | 典型生命周期 |
| --- | --- | --- |
| Stable identity / preferences | 长期偏好、沟通方式、价值取向 | 更新慢，需高置信度 |
| Active goals / projects | 当前重点项目、面试准备、旅行计划 | 数天到数月 |
| Open loops / commitments | 等待回复、答应发送材料、未完成任务 | 直到完成/取消 |
| Relationship state | 当前重要人物、合作关系、关系变化 | 随交互演化 |
| Current mode / condition | 近期工作模式、临时优先级、所在阶段 | 小时到数周 |



每个 State item 都应该至少具有 value、confidence、last_updated、freshness/TTL 和 source_pointer。这样它不是“用户画像标签”，而是一个有时间感和证据链的动态判断。

## 7. State Transition：系统不仅要知道你是谁，还要知道你如何变化

如果 User State 随时间演化，那么很有价值的一类数据不是事件本身，而是 State Transition（状态转移）：某个新事件让用户从什么状态变成什么状态。

```text
Before:
  Considering joining company

Event:
  Conversation with founder

After:
  Strong interest in joining
  Concern: role ownership unclear
```



长期积累的 State Transition 可以让 Personal AI 理解的不只是“你的历史”，而是“你是怎样成为今天的你”。这比静态 Knowledge Graph（知识图谱）更接近真正的 longitudinal personalization（纵向个性化）。

## 8. Working Context：Agent 不需要整个人生，只需要此刻足够的信息

Current User State 仍然可能包含几十或上百条信息，因此不应该全部塞进模型 Context Window。真正进入一次推理的应该是 Working Context（工作上下文）：由当前任务、环境和 User State 投影出来的最小上下文集合。

```text
Long-term Memory
       ↓ (selective retrieval)
Current User State + Current Situation + Current Task
       ↓
Working Context
       ↓
Agent
```



The goal is not maximum context. The goal is minimum sufficient context.

因此，成熟的 Personal AI 不是“Context 越多越好”。它应该主动做 Context Compression（上下文压缩）、Relevance Ranking（相关性排序）和 Context Assembly（上下文组装）。

## 9. Retrieval：Memory 应是 enrichment path，而不是默认路径

Agent 正常工作时应优先依赖 Current User State。如果 State 足以回答，就不需要搜索全部历史；只有当任务需要证据、细节、时间演化或不确定性消解时，才调用 Memory Retrieval。

```text
User / Environment
        ↓
Current User State
        ↓
Is state sufficient?
   ┌────┴────┐
  yes       no
   ↓         ↓
Reason    Retrieve Memory
              ↓
           Evidence
              ↓
        Update State?
              ↓
            Reason
```



这种设计降低 token、latency 和 retrieval noise，同时让 Agent 维持一个连续、稳定的“当前用户模型”。

## 10. Proactive Intelligence：从“用户问”到“系统注意到”

Personal AI 的高级阶段不是更好的问答，而是 Proactive Intelligence（主动智能）：系统持续观察 Context 和 State 的变化，在正确的时间决定是否应该 Surface（浮现）一条信息或触发一个 Action。

Proactive Surfacing 的核心不只是 relevance，还包括 timing、interruptibility、urgency、confidence 和 user preference。AI glasses 的优势在这里尤其明显：它既是全天候 Capture endpoint，又拥有接近用户视线的低摩擦 Output Surface。

## 11. Action：Personal Context 的最终价值兑现层

当系统知道“发生了什么、当前状态是什么、还有什么未闭环”，Action 就不再只是通用 Agent tool call，而是有 Personal Context 支撑的下一步。比如根据会议承诺起草邮件、根据 open loop 创建提醒、根据关系和历史准备下一次见面。

Hardware is the sensor. Context is the asset. Agent is the value-realization layer.

## 12. Personal Context 的长期护城河

| Layer | 可替代性 | 长期价值 |
| --- | --- | --- |
| Hardware endpoint | 中 | 设备会迭代、形态会变化 |
| Foundation model / ASR | 高 | 模型可购买、可替换 |
| Prompt / workflow | 高 | 容易复制 |
| Raw transcript archive | 中 | 有数据价值，但缺结构 |
| Longitudinal Memory | 低 | 长期积累难复制 |
| User State evolution | 很低 | 反映当前和变化轨迹 |
| Relationship / commitment graph | 很低 | 高度个人化 |
| Retrieval + Context Assembly | 低 | 决定模型是否真正“懂你” |
| Proactive timing model | 低 | 依赖长期行为反馈和信任 |



## 13. 一句话定义

Personal AI is a continuously updated model of the user, grounded in memory, compressed into current state, and activated through the right context at the right moment.

对应中文可以概括为：Personal Context Layer 的目标不是保存一切，而是持续理解一个人；Memory 保存证据，User State 表示现在，Working Context 服务当下任务，Agent 在此基础上完成推理、主动提醒和行动。
