/*
 * 问卷定义（唯一数据源）— 支持多版本
 * ------------------------------------------------------------
 * - v1.2（当前版本）：33 道研究题内容与选项完全不变（qid 与统计意义不动），新增：
 *   ① 主题式分组 V12_PARTS（6 个部分）与分页布局 V12_PAGES（无开放反馈题）
 *   （问卷页由“逐题翻页”升级为“分组分页”，进度按部分计算）。界面/报表题号仍由 SCHEMA.noOf(qid) 动态生成。
 * - v1.1：在 v1.0 基础上新增“收费模式认知”题(id=q33，v1.1 第12题)；第15题(q14)改为多选（实际付费经历）、
 *   第16题(q15)注明仅个人承担、第17题(q16)仅对从未付费者展示（逻辑见 lib/logic.js）。v1.1 共 33 题。
 *   所有报表/图表/后台的题号一律通过 SCHEMA.noOf(qid) 取得，禁止在其他文件硬编码“第N题”，避免题号与 qid 错位。
 * - v1.0（历史版本）：保留原始 32 题完整定义，用于旧答卷的查看、导出与统计映射，不做任何改动。
 * - 数据按 qid 存储，按 record.version 选择对应版本题库解析；旧数据不会错映射到新版字段。
 * 服务端 require('./schema.js')，浏览器 <script src="/js/schema.js"> 挂到 window.AI_SURVEY_SCHEMA。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AI_SURVEY_SCHEMA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 选项构造器：exclusive 表示与其他选项互斥（选中它时自动清空同题其它选项）
  function opts(list) {
    return list.map(function (x) {
      if (typeof x === 'string') return { k: x, t: x };
      return { k: x[0], t: x[1], exclusive: !!x[2] };
    });
  }

  var TOOLS = [
    ['A', 'DeepSeek'],
    ['B', '豆包'],
    ['C', '腾讯元宝'],
    ['D', '腾讯 WorkBuddy'],
    ['E', '通义千问'],
    ['F', 'Kimi'],
    ['G', '文心一言'],
    ['H', 'ChatGPT'],
    ['I', 'WPS AI'],
    ['J', 'Microsoft Copilot']
  ];

  var PARTS = [
    { no: 1, title: '第一部分：基本情况', desc: '' },
    { no: 2, title: '第二部分：AI工具认知与使用情况', desc: '' },
    { no: 3, title: '第三部分：AI工具使用方式与付费情况', desc: '' },
    { no: 4, title: '第四部分：AI使用中的问题与需求', desc: '' },
    { no: 5, title: '第五部分：不同人群的具体需求', desc: '' },
    { no: 6, title: '第六部分：需求强度与现有解决方式', desc: '' },
    { no: 7, title: '第七部分：后续参与意愿', desc: '' }
  ];

  // ============ 题目构建（v1.0 / v1.1 / v1.2 共用，差异点用 v11 / v12 控制） ============
  function buildQuestions(v11, v12) {
    var Q = [];
    function add(q) { Q.push(q); }

    /* -------- 第一部分 -------- */
    add({ id: 'q1', part: 1, type: 'single', required: true, text: '您的年龄属于哪个范围？',
      options: opts([['A', '12岁及以下'], ['B', '13—15岁'], ['C', '16—17岁'], ['D', '18—22岁'], ['E', '23—30岁'], ['F', '31—45岁'], ['G', '46—59岁'], ['H', '60岁及以上']]) });
    add({ id: 'q2', part: 1, type: 'single', required: true, text: '您目前的主要身份是？',
      options: opts([['A', '初中生'], ['B', '高中生'], ['C', '大专生'], ['D', '本科生'], ['E', '研究生'], ['F', '企业职员'], ['G', '个体经营者'], ['H', '自由职业者'], ['I', '家庭照护者'], ['J', '退休人员'], ['K', '其他']]) });
    add({ id: 'q3', part: 1, type: 'single', required: true, text: '您平时使用智能手机或电脑的熟练程度如何？',
      options: opts([['A', '非常熟练'], ['B', '比较熟练'], ['C', '基本会使用'], ['D', '不太熟练'], ['E', '很少使用']]) });
    add({ id: 'q4', part: 1, type: 'single', required: true, text: '您每天使用手机、电脑或平板的时间大约是多少？',
      options: opts([['A', '少于1小时'], ['B', '1—2小时'], ['C', '2—4小时'], ['D', '4—6小时'], ['E', '6小时以上'], ['F', '不确定']]) });

    /* -------- 第二部分 -------- */
    add({ id: 'q5', part: 2, type: 'single', required: true, text: '您是否听说过人工智能（AI）？',
      options: opts([['A', '非常了解'], ['B', '比较了解'], ['C', '听说过，但不太了解'], ['D', '只知道一些相关产品'], ['E', '完全不了解']]) });
    add({ id: 'q6', part: 2, type: 'multi', required: true, text: '您听说过以下哪些AI工具？',
      instruction: '仅统计“听说过”，与实际使用情况分开填写',
      options: opts(TOOLS.concat([['K', '其他AI工具', true], ['L', '一个都没听说过', true]])) });
    add({ id: 'q7', part: 2, type: 'multi', required: true, text: '您实际使用过以下哪些AI工具？',
      instruction: '仅选择实际使用过的工具；从未使用可选最后一项',
      options: opts(TOOLS.concat([['K', '其他AI工具', true], ['L', '从未使用过AI工具', true], ['M', '不确定自己使用的工具是否属于AI', true]])) });
    add({ id: 'q8', part: 2, type: 'single', required: true, text: '您使用AI工具的频率如何？',
      options: opts([['A', '每天多次'], ['B', '每天一次左右'], ['C', '每周3—5次'], ['D', '每周1—2次'], ['E', '每月偶尔使用'], ['F', '只使用过一两次'], ['G', '从未使用过']]) });
    add({ id: 'q9', part: 2, type: 'multi', required: true, text: '您通常通过什么设备使用AI工具？',
      options: opts([['A', '手机浏览器'], ['B', '手机App'], ['C', '电脑浏览器'], ['D', '电脑客户端'], ['E', '平板电脑'], ['F', '其他设备'], ['G', '从未使用过', true]]) });
    add({ id: 'q10', part: 2, type: 'multi', required: true, text: '您通常使用AI工具完成哪些事情？',
      options: opts([
        ['A', '搜索信息和解答问题'], ['B', '学习知识、理解难题'], ['C', '写作、润色和整理文字'],
        ['D', '制作Word、Excel、PPT等办公资料'], ['E', '简历制作和求职准备'],
        ['F', '图片生成与编辑'], ['G', '视频生成与剪辑'], ['H', '编程和技术辅助'],
        ['I', '数据整理和分析'], ['J', '工作效率提升'], ['K', '营销推广和商业经营'],
        ['L', '日常生活咨询'], ['M', '娱乐聊天'], ['N', '没有使用过AI', true]
      ]) });
    add({ id: 'q11', part: 2, type: 'single', required: true, text: '您对AI工具的使用能力自我评价如何？',
      options: opts([
        ['A', '只会进行简单提问'], ['B', '能够使用AI完成常见任务'],
        ['C', '能够通过优化提示词获得更好的结果'], ['D', '能够使用多种AI工具配合完成任务'],
        ['E', '能够建立固定的AI工作流程'], ['F', '能够使用自动化或API等进阶功能'],
        ['G', '不会使用AI工具']
      ]) });

    /* -------- v1.1 新增：付费模式认知（第三部分开头） -------- */
    if (v11) {
      add({ id: 'q33', part: 3, type: 'single', required: true, text: '您是否清楚自己使用的AI工具属于免费版、会员版还是其他收费模式？',
        options: opts([['A', '非常清楚'], ['B', '大致清楚'], ['C', '不太清楚'], ['D', '完全不清楚'], ['E', '从未使用过AI']]) });
    }

    /* -------- 第三部分 -------- */
    add({ id: 'q12', part: 3, type: 'multi', required: true, text: '您通常通过哪些方式使用AI工具？',
      options: opts([
        ['A', '免费网页端'], ['B', '免费手机App'], ['C', '免费电脑客户端'],
        ['D', '免费使用额度或积分'], ['E', '付费月度会员'], ['F', '付费年度会员'],
        ['G', 'API按实际使用量付费'], ['H', '购买积分包或额外额度'],
        ['I', '通过第三方平台购买AI服务'], ['J', '学校或公司提供的账号'],
        ['K', '不清楚具体使用方式', true], ['L', '从未使用过AI', true]
      ]) });
    add({ id: 'q13', part: 3, type: 'matrix', required: true, text: '您对以下AI服务模式的了解程度如何？', instruction: '每一行选择一项',
      rows: [['A', '免费网页端或App'], ['B', '免费使用额度或积分'], ['C', '月度会员订阅'], ['D', '年度会员订阅'], ['E', 'API按Token或实际用量计费'], ['F', '购买额外积分或使用额度'], ['G', '企业团队订阅']],
      cols: [['1', '完全不了解'], ['2', '听说过'], ['3', '知道基本原理'], ['4', '实际使用过']] });

    if (v11) {
      // v1.1 第15题（q14）：改为多选，可同时选择多种付费方式；去掉与多选重复的“多种付费方式都有”；“从未付费/不确定”与其他选项互斥
      add({ id: 'q14', part: 3, type: 'multi', required: true, text: '您目前为AI工具付过哪些费用？',
        instruction: '可多选，选择所有符合的付费方式；“从未付费”“不确定”与其他选项互斥',
        options: opts([
          ['A', '从未付费', true], ['B', '购买过月度会员'], ['C', '购买过年度会员'],
          ['D', '购买过额外积分或使用额度'], ['E', '使用过API按量付费服务'],
          ['F', '通过第三方平台购买过AI服务'], ['G', '学校或公司承担费用'],
          ['I', '不确定', true]
        ]) });
    } else {
      add({ id: 'q14', part: 3, type: 'single', required: true, text: '您目前是否为AI工具付过费？',
        options: opts([
          ['A', '从未付费'], ['B', '购买过月度会员'], ['C', '购买过年度会员'],
          ['D', '购买过额外积分或使用额度'], ['E', '使用过API按量付费服务'],
          ['F', '通过第三方平台购买过AI服务'], ['G', '学校或公司承担费用'],
          ['H', '多种付费方式都有'], ['I', '不确定']
        ]) });
    }

    add({ id: 'q15', part: 3, type: 'single', required: true, text: '您每月在AI工具上的个人支出大约是多少？',
      instruction: v11 ? '仅填写个人实际承担的金额，不含学校或公司承担的费用' : '',
      options: opts([['A', '0元'], ['B', '1—10元'], ['C', '11—30元'], ['D', '31—50元'], ['E', '51—100元'], ['F', '101—200元'], ['G', '200元以上'], ['H', '不确定或不方便回答']]) });

    add({ id: 'q16', part: 3, type: 'multi', required: true, text: '如果您没有购买过AI付费服务，主要原因是什么？',
      instruction: v11 ? '仅从未购买过AI付费服务的受访者作答' : '未购买过可选最符合的一项或多项',
      options: opts([
        ['A', '免费版本已经足够使用'], ['B', '使用频率较低'], ['C', '不知道付费版本有什么区别'],
        ['D', '不知道哪些工具值得购买'], ['E', '觉得价格太贵'], ['F', '不会使用高级功能'],
        ['G', '担心自动续费或额外收费'], ['H', '支付方式不方便'], ['I', '暂时没有付费需求'],
        ['J', '其他原因']
      ]) });
    add({ id: 'q17', part: 3, type: 'multi', required: true, maxSelect: 3, text: '您愿意为什么样的AI能力付费？', instruction: '最多选3项',
      options: opts([
        ['A', '更准确的回答和更强的推理能力'], ['B', '更大的文件处理能力'], ['C', '更高的使用额度'],
        ['D', '自动完成办公任务'], ['E', '自动整理资料和生成报告'], ['F', '图片、视频等内容创作'],
        ['G', 'AI学习和专业指导'], ['H', 'AI销售、营销和经营辅助'],
        ['I', '能够连接其他软件完成任务'], ['J', '专属人工指导和技术支持'],
        ['K', '暂时不愿意付费', true], ['L', '不了解，无法判断', true]
      ]) });

    /* -------- 第四部分 -------- */
    add({ id: 'q18', part: 4, type: 'multi', required: true, text: '您在使用AI工具时遇到过哪些问题？',
      options: opts([
        ['A', '不知道应该选择哪个AI工具'], ['B', '不知道如何向AI提出问题'],
        ['C', 'AI提供的信息不准确'], ['D', '不知道如何核实AI答案'],
        ['E', 'AI生成的内容不能直接使用'], ['F', '不会处理图片、文件或复杂任务'],
        ['G', '免费额度不够用'], ['H', '付费价格较高'],
        ['I', '不知道如何将AI应用到实际工作或学习中'], ['J', '操作复杂，学习成本较高'],
        ['K', '担心个人信息或资料泄露'], ['L', '没有遇到明显问题', true],
        ['M', '从未使用过AI', true]
      ]) });
    add({ id: 'q19', part: 4, type: 'multi', required: true, maxSelect: 3, text: '您最希望AI帮助自己解决哪些问题？', instruction: '最多选3项',
      options: opts([
        ['A', '提高学习效率'], ['B', '提高办公效率'], ['C', '减少重复性工作'],
        ['D', '提高信息搜索和整理能力'], ['E', '提升内容创作能力'], ['F', '提升求职和职业竞争力'],
        ['G', '提升经营和赚钱能力'], ['H', '解决日常生活中的问题'], ['I', '学习新技能'],
        ['J', '目前没有明确需求', true]
      ]) });

    /* -------- 第五部分：分支题 -------- */
    add({ id: 'q20', part: 5, type: 'multi', required: true, maxSelect: 3, text: '如果您是中学生，您最希望AI在哪些方面提供帮助？', instruction: '最多选3项',
      options: opts([
        ['A', '解释课堂上没有听懂的知识'], ['B', '理解数学、英语等学科难点'],
        ['C', '整理知识点和错题'], ['D', '制定学习计划'], ['E', '练习英语口语和语言表达'],
        ['F', '提高信息搜索和辨别能力'], ['G', '学习正确使用AI工具'], ['H', '暂时没有需求', true]
      ]) });
    add({ id: 'q21', part: 5, type: 'multi', required: true, maxSelect: 3, text: '如果您是大学生，您最希望AI在哪些方面提供帮助？', instruction: '最多选3项',
      options: opts([
        ['A', '理解专业课程和知识难点'], ['B', '提高学习效率、整理学习资料'],
        ['C', '提升Word、Excel、PPT等办公能力'], ['D', '制作求职简历、准备面试'],
        ['E', '寻找实习和就业机会'], ['F', '制作自媒体内容'],
        ['G', '学习AI工具和实际应用方法'], ['H', '探索AI创业和商业机会'], ['I', '暂时没有需求', true]
      ]) });
    add({ id: 'q22', part: 5, type: 'multi', required: true, maxSelect: 3, text: '如果您是职场人士，您最希望AI在哪些方面提供帮助？', instruction: '最多选3项',
      options: opts([
        ['A', '撰写和整理工作文档'], ['B', '制作PPT和Excel表格'], ['C', '整理会议记录和工作资料'],
        ['D', '数据分析和报告制作'], ['E', '客户沟通和销售支持'], ['F', '营销推广和内容创作'],
        ['G', '自动化处理重复工作'], ['H', '学习新技能和职业提升'], ['I', '暂时没有需求', true]
      ]) });
    add({ id: 'q23', part: 5, type: 'multi', required: true, maxSelect: 3, text: '如果您是个体经营者或自由职业者，您最希望AI在哪些方面提供帮助？', instruction: '最多选3项',
      options: opts([
        ['A', '商品介绍和产品资料制作'], ['B', '短视频和社交媒体内容创作'],
        ['C', '客户咨询和客服回复'], ['D', '商品推广和营销策划'],
        ['E', '客户资料和经营信息整理'], ['F', '销售分析和经营数据整理'],
        ['G', '提高日常经营效率'], ['H', '降低经营成本'], ['I', '暂时没有需求', true]
      ]) });
    add({ id: 'q24', part: 5, type: 'multi', required: true, maxSelect: 3, text: '如果您是老年人，您最希望AI在哪些方面提供帮助？', instruction: '最多选3项',
      options: opts([
        ['A', '学习使用智能手机和常用软件'], ['B', '辨别网络谣言和诈骗信息'],
        ['C', '搜索生活办事信息'], ['D', '学习使用线上购物和支付功能'],
        ['E', '照片、视频和文件整理'], ['F', '通过语音进行信息查询'],
        ['G', '理解复杂的文字和信息'], ['H', '学习使用AI聊天工具'], ['I', '暂时没有需求', true]
      ]) });

    /* -------- 第六部分 -------- */
    add({ id: 'q25', part: 6, type: 'single', required: true, text: '您认为AI能够帮助解决的问题，对您有多重要？',
      options: opts([
        ['A', '非常重要，经常影响我的学习、工作或生活'], ['B', '比较重要，有时影响我'],
        ['C', '一般，偶尔遇到'], ['D', '不太重要，可以自己解决'], ['E', '没有明显影响']
      ]) });
    add({ id: 'q26', part: 6, type: 'multi', required: true, text: '当您遇到这些问题时，通常如何解决？',
      options: opts([
        ['A', '自己搜索网络资料'], ['B', '使用免费的AI工具'], ['C', '观看视频教程'],
        ['D', '向同学、朋友或家人请教'], ['E', '向老师或专业人士请教'],
        ['F', '购买课程或服务'], ['G', '使用付费AI工具'], ['H', '暂时不解决'], ['I', '其他方式']
      ]) });
    add({ id: 'q27', part: 6, type: 'single', required: true, text: '您过去一年是否为解决类似问题花过钱？',
      options: opts([['A', '没有花过钱'], ['B', '1—30元'], ['C', '31—100元'], ['D', '101—300元'], ['E', '301—1000元'], ['F', '1000元以上'], ['G', '不方便回答']]) });
    add({ id: 'q28', part: 6, type: 'single', required: true, text: '如果有一项真正能够解决您上述问题的服务，您可以接受的价格是？',
      options: opts([['A', '只考虑免费服务'], ['B', '1—9元'], ['C', '10—29元'], ['D', '30—59元'], ['E', '60—99元'], ['F', '100—299元'], ['G', '300—999元'], ['H', '1000元以上'], ['I', '暂时无法判断']]) });
    add({ id: 'q29', part: 6, type: 'single', required: true, text: '您更喜欢哪种服务方式？',
      options: opts([['A', '短视频和图文教程'], ['B', '系统课程'], ['C', '一对一指导'], ['D', '线上群组指导'], ['E', '直接提供整理好的工具或资料'], ['F', '由家人、老师或专业人员协助'], ['G', '自动化工具或软件'], ['H', '暂时不需要']]) });

    /* -------- 第七部分 -------- */
    add({ id: 'q30', part: 7, type: 'single', required: true, text: '如果未来推出与AI学习、办公或生活应用相关的免费体验活动，您是否愿意参加？',
      options: opts([['A', '非常愿意'], ['B', '比较愿意'], ['C', '看具体活动内容'], ['D', '不太愿意'], ['E', '不愿意']]) });
    add({ id: 'q31', part: 7, type: 'single', required: true, text: '如果未来开展进一步的线上需求交流，您是否愿意参与？',
      options: opts([['A', '愿意'], ['B', '暂时不愿意'], ['C', '需要了解具体内容后再决定']]) });
    add({ id: 'q32', part: 7, type: 'multi', required: true, maxSelect: 3, text: '您希望未来能够获得哪些AI相关内容或服务？', instruction: '最多选3项',
      options: opts([
        ['A', 'AI工具推荐和使用教程'], ['B', 'AI学习和办公技巧'], ['C', 'AI求职和职业发展指导'],
        ['D', 'AI内容创作指导'], ['E', 'AI商业应用和创业案例'], ['F', 'AI日常生活应用'],
        ['G', 'AI防诈骗和信息辨别知识'], ['H', '暂时没有需求', true]
      ]) });

    // 按版本内顺序重新编号（题号随版本变化，qid 永远不变）
    Q.forEach(function (q, i) { q.no = i + 1; });
    return Q;
  }

  var V10_QUESTIONS = buildQuestions(false);
  var V11_QUESTIONS = buildQuestions(true);
  var V12_QUESTIONS = buildQuestions(true, true);
  // v1.2 必填项优化（任务书要求：必填不超过总题量约三分之一；旧版 v1.0/v1.1 保持原样）
  // 核心研究判断：基本情况 q1/q2、AI认知与使用 q5/q7、付费经历与意愿 q14/q17、
  // 核心需求 q19、需求重要性与付费意愿 q25/q27/q28。
  // 身份分支题 q20–q24 互斥适用（任一时刻只显示 1 题），由 logic.isRequired 动态要求必答，
  // 因此静态必填 10 题，实际最多 11 题，不超过总题量 33 的约三分之一。
  var V12_REQUIRED_IDS = ['q1', 'q2', 'q5', 'q7', 'q14', 'q17', 'q19', 'q25', 'q27', 'q28'];
  V12_QUESTIONS.forEach(function (q) { q.required = V12_REQUIRED_IDS.indexOf(q.id) >= 0; });
  var LEGACY = { 'v1.0': { version: 'v1.0', questions: V10_QUESTIONS, parts: PARTS }, 'v1.1': { version: 'v1.1', questions: V11_QUESTIONS, parts: PARTS } };

  /* ============ v1.2 主题式分组与分页（qid 不变，仅展示布局） ============ */
  var V12_PARTS = [
    { no: 1, title: '第一部分：基本情况与AI认知', qids: ['q1', 'q2', 'q3', 'q4', 'q5'] },
    { no: 2, title: '第二部分：AI使用行为', qids: ['q6', 'q7', 'q8', 'q9', 'q10', 'q11'] },
    { no: 3, title: '第三部分：AI使用需求与痛点', qids: ['q18', 'q19', 'q20', 'q21', 'q22', 'q23', 'q24'] },
    { no: 4, title: '第四部分：AI付费经历与付费意愿', qids: ['q33', 'q12', 'q13', 'q14', 'q15', 'q16', 'q17'] },
    { no: 5, title: '第五部分：服务偏好与信任顾虑', qids: ['q25', 'q26', 'q27', 'q28', 'q29'] },
    { no: 6, title: '第六部分：补充信息与后续参与意愿', qids: ['q30', 'q31', 'q32'] }
  ];
  // 分页：单选每页2-4题，多选每页1-2题，矩阵独立页，开放题独立页
  var V12_PAGES = [
    { part: 1, qids: ['q1', 'q2', 'q3', 'q4'] },
    { part: 1, qids: ['q5', 'q6'] },
    { part: 2, qids: ['q7', 'q8'] },
    { part: 2, qids: ['q9', 'q10'] },
    { part: 2, qids: ['q11'] },
    { part: 3, qids: ['q18', 'q19'] },
    { part: 3, branch: true, qids: ['q20', 'q21', 'q22', 'q23', 'q24'] },
    { part: 4, qids: ['q33', 'q12'] },
    { part: 4, qids: ['q13'] },
    { part: 4, qids: ['q14', 'q15', 'q16'] },
    { part: 4, qids: ['q17'] },
    { part: 5, qids: ['q25', 'q26'] },
    { part: 5, qids: ['q27', 'q28', 'q29'] },
    { part: 6, qids: ['q30', 'q31', 'q32'] }
  ];

  function questionsFor(version) {
    if (version === 'v1.0' || version === 'v1.1') return LEGACY[version].questions;
    return V12_QUESTIONS;
  }
  /** 分组：v1.2 用主题分组（含 qids）；v1.0/v1.1 用旧 PARTS（按 q.part 匹配） */
  function partsFor(version) {
    if (version === 'v1.0' || version === 'v1.1') return PARTS;
    return V12_PARTS;
  }
  /** 分页布局：仅 v1.2 有；旧版本返回 null（前端回退逐题模式，仅用于历史查看） */
  function pagesFor(version) {
    return (version === 'v1.0' || version === 'v1.1') ? null : V12_PAGES;
  }
  /** 当前版本（v1.2）中某 qid 对应的题号；报表与界面统一用它取题号，避免手写题号错位 */
  function noOf(qid) {
    for (var i = 0; i < V12_QUESTIONS.length; i++) if (V12_QUESTIONS[i].id === qid) return V12_QUESTIONS[i].no;
    return qid;
  }

  return {
    version: 'v1.2',
    versions: ['v1.0', 'v1.1', 'v1.2'],
    title: 'AI使用与实际需求调查平台 · AI工具使用与实际需求调查问卷',
    projectName: 'AI使用与实际需求调查平台',
    estimatedMinutes: 6,
    parts: V12_PARTS,
    pages: V12_PAGES,
    questions: V12_QUESTIONS,
    legacy: LEGACY,
    questionsFor: questionsFor,
    partsFor: partsFor,
    pagesFor: pagesFor,
    noOf: noOf
  };
});
