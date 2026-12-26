import type { Game, Scene, Option } from "./runtime.js";
import { emptyRuleCatalog, type RuleCondition } from "./workflowRules.js";

const cast = [
  {
    id: "lin",
    name: "林岚",
    content: { speechStyle: "剪辑师，短句，习惯先报时间。" },
  },
  {
    id: "xu",
    name: "许伯",
    content: { speechStyle: "渡工，用潮汐和渔谚打比方。" },
  },
  {
    id: "qiao",
    name: "乔禾",
    content: { speechStyle: "实习记者，爱追问证据和署名。" },
  },
];
const days = [
  [
    "雾港来信",
    "广播室",
    "夜里十一点十七分，值班台的信号灯亮了。耳机里有人敲了三下玻璃。你摘下耳机，窗外只有海。信封沿门缝滑进来，落款是三年前沉没的渡船。",
    "零点整。播没剪过的那一面。",
    "拆开信封，留下母带",
    "把信封交给值班长",
    "母带的铁盒背面刻着一行小字，‘请听左声道’。",
    "值班长掂了掂信封，径直把它锁进了抽屉。",
  ],
  [
    "倒行的潮",
    "旧码头",
    "潮水退下去，石阶上露出两排锈红色数字。失事那夜的水位线比航行报告上写的低了整整一米。许伯把烟掐在掌心里。",
    "潮往回走，人的话也能往回走。你敢替我作证么？",
    "替许伯录一份证词",
    "只拍下刻度",
    "他把那天的名字逐个念了一遍。最后一个是你父亲。",
    "相片里有半个背影。快门响过，许伯已经走远了。",
  ],
  [
    "没有署名的稿子",
    "报社",
    "乔禾在废稿箱里翻出一张校样。标题下的铅字被刀片刮过，迎着光，仍能读到‘停航令’。窗外送报的车响了两声铃。",
    "如果我们都不肯签名，明天谁来证明今天？",
    "在稿件上签名",
    "要求匿名刊发",
    "印刷机开动，你的名字第一次和父亲的名字印在了一起。",
    "夜班编辑在署名栏压上一枚方章，‘消息待核’。",
  ],
  [
    "静音区",
    "灯塔",
    "墙上的钟停在十一点十七分。林岚拔掉右声道的插头，监听音箱里，警笛压过了远处的汽轮声。",
    "差九秒。有人把警报往后挪了九秒。",
    "校准两路时钟",
    "保留原始时间码",
    "两条波形严丝合缝。船是在警报之后离岸的。",
    "两个时间在屏幕上并排闪烁，谁也说服不了谁。",
  ],
  [
    "候船室",
    "旧码头",
    "失踪者的家属把椅子摆成半圆，给你留了最靠门的位置。他们带来一本登记簿，空白页夹着一张褪色船票。",
    "船票有去有回。有些人等的，是告别那一程。",
    "邀请家属到直播间",
    "让家属在家收听",
    "他们把船票交到你手里。票背写满了想说的话。",
    "门口的椅子空了。许伯把它推回了人群。",
  ],
  [
    "停刊前夜",
    "档案馆",
    "档案柜里躺着最后一份调度单。签字人的笔迹很熟悉，你在小学的成绩单上见过无数次。乔禾把笔递过来。",
    "你父亲签了字，这部分也能登吗？",
    "公开完整调度单",
    "隐去签名",
    "传真机吐出回执。这次没人能把父亲的名字从纸上刮掉了。",
    "黑色墨水慢慢洇开，盖住了那个总爱写得很大的姓。",
  ],
  [
    "最后九秒",
    "广播室",
    "直播灯亮起。玻璃另一侧的林岚把推子交给你。海面上第一班渡船亮着灯，在防波堤外等候开航的许可。",
    "还剩九秒。你来决定，港口明天会听见什么。",
  ],
];
const finales = [
  [
    "BAD",
    "空频",
    "关掉发射机",
    "灯灭了。早班渡船照常离港。三年后，门缝里又滑进一封同样的信。",
  ],
  [
    "BAD",
    "剪刀手",
    "播出删节片段",
    "掌声盖过了剪接处的一声轻响。你坐到值班长的椅子上，拿起他留下的剪刀。",
  ],
  [
    "BAD",
    "替罪者",
    "只公布签名",
    "人群围在你家门口。真正下令开航的人在晨报上宣布，调查到此结束。",
  ],
  [
    "NORMAL",
    "潮痕",
    "送交听证会",
    "许伯在听证席上坐了很久。散会时，他脱下帽子，向你点了点头。",
  ],
  [
    "NORMAL",
    "迟到的头版",
    "交给报社出版",
    "油墨沾满乔禾的手。街头的报箱前排起长队，这是报社最后一期，也是第一份号外。",
  ],
  [
    "HAPPY",
    "归航",
    "让家属接过话筒",
    "他们没有哭，只是一人一句报出亲人的名字。对岸的船鸣笛回应，一声接着一声。",
  ],
  [
    "TRUE",
    "雾散以后",
    "同步播出母带与调度单",
    "警报、调度令和父亲的拒绝在同一条时间线上响起。你终于听清最后三个字，‘别开船’。港口升起红旗，渡船停了下来。",
  ],
];
/** 根据结局序号构造证据门槛，真结局同时要求母带、校时和公开记录。 */
function requirement(index: number): RuleCondition {
  const flag = (day: number): RuleCondition => ({
    kind: "flag",
    key: "day" + day,
    op: "eq",
    value: true,
  });
  if (index === 6)
    return {
      kind: "all",
      conditions: [
        {
          kind: "item",
          ownerId: "player",
          itemId: "tape",
          op: "gte",
          value: 1,
        },
        flag(4),
        flag(6),
      ],
    };
  if (index === 5) return { kind: "all", conditions: [flag(2), flag(5)] };
  return index >= 3 ? flag(index - 1) : { kind: "always" };
}

/** 创建可离线游玩的七日故事，分支结果在独立场景展示。 */
export function harbor(): Game {
  const catalog = emptyRuleCatalog();
  catalog.items.push({
    id: "tape",
    name: "母带",
    description: "左声道留有原始警报",
    unique: true,
    consumable: false,
    stackable: false,
    initialOwners: [],
    worldQuantity: 1,
    keyItem: true,
  });
  catalog.flags = days
    .slice(0, -1)
    .map((row, i) => ({
      key: "day" + (i + 1),
      label: row[4],
      initial: false,
      type: "boolean",
    }));
  catalog.playerAttributes = [
    { key: "trust", label: "信任", initial: 0, min: 0, max: 6 },
  ];
  const scenes: Scene[] = [];
  days.forEach(([title, location, body, line, ...actions], i) => {
    const day = i + 1;
    const choices: Option[] = [];
    const speaker = cast[[0, 1, 2, 0, 1, 2, 0][i]].id;
    scenes.push({
      id: "day" + day,
      title,
      location,
      day,
      body,
      line,
      speaker,
      choices,
    });
    if (day === days.length) {
      finales.forEach(([ending, name, label, text], index) => {
        const target = "end" + index;
        choices.push({ label, target });
        scenes.push({
          id: target,
          title: name,
          location,
          day,
          body: text,
          ending,
          gate: requirement(index),
          choices: [],
        });
      });
      return;
    }
    actions.slice(0, 2).forEach((label, index) => {
      const target = "after" + day + "-" + index;
      const effects: NonNullable<Option["effects"]> = [];
      if (!index) {
        effects.push(
          { kind: "setFlag", key: "day" + day, value: true },
          {
            kind: "attributeDelta",
            subjectId: "player",
            key: "trust",
            delta: 1,
          },
        );
        if (day === 1)
          effects.push({
            kind: "grantItem",
            ownerId: "player",
            itemId: "tape",
            quantity: 1,
          });
      }
      choices.push({ label, target, effects });
      scenes.push({
        id: target,
        day,
        title: label,
        body: actions[index + 2],
        location,
        speaker,
        message: [
          "把今天的声音留好。别降噪。",
          "明早潮低，来时穿双旧鞋。",
          "我明天要交稿，你还愿意接受采访吗？",
          "时钟的电池我拆了。留证。",
          "大伙都在听，慢些讲。",
          "版面留好了，等你的消息。",
        ][i],
        post: [
          "有人听见昨晚电台的敲窗声吗？",
          "旧渡口暂时封闭，测绘员进场了。",
          "晚报今天又没送到。",
          "灯塔重新亮了！",
          "候船室有人在发三年前的寻人启事。",
          "明早第一班船会准时开吗？",
        ][i],
        choices: [
          { label: "前往" + days[i + 1][1], target: "day" + (day + 1) },
        ],
      });
    });
  });
  return {
    title: "雾港来信",
    scenes,
    cast,
    catalog,
    initial: {
      inventory: { player: { tape: 0 } },
      relationships: {},
      events: {},
      attributes: { player: { trust: 0 } },
      flags: Object.fromEntries(catalog.flags.map((f) => [f.key, false])),
    },
  };
}
