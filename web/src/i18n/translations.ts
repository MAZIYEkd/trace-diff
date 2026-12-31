export type Locale = 'en' | 'zh' | 'ja';

export interface Translations {
  tagline: string;
  privacyBadge: string;
  uploadButton: string;
  sampleLabel: string;
  samples: {
    checkout: { title: string; summary: string };
    rag: { title: string; summary: string };
    ci: { title: string; summary: string };
  };
  tabs: {
    diff: string;
    baseline: string;
    candidate: string;
    stats: string;
    markdown: string;
  };
  summary: {
    wallTime: string;
    criticalPath: string;
    parallelism: string;
    spans: string;
    errors: string;
    cpShift: string;
    entered: string;
    exited: string;
    noCpShift: string;
    added: string;
    removed: string;
    faster: string;
    slower: string;
    unchanged: string;
  };
  controls: {
    highlightCp: string;
    resetZoom: string;
    searchPlaceholder: string;
    diffLayout: string;
    sideBySide: string;
    stacked: string;
    copyMarkdown: string;
    copied: string;
    shortcutsHint: string;
    scaleShared: string;
  };
  flamegraph: {
    baselineTitle: string;
    candidateTitle: string;
    emptyState: string;
    zoomedTo: string;
    start: string;
    duration: string;
    selfTime: string;
    service: string;
    deltaVsBase: string;
    onCriticalPath: string;
    errorStatus: string;
    clickToInspect: string;
    matches: string;
  };
  inspector: {
    title: string;
    close: string;
    spanId: string;
    parent: string;
    root: string;
    status: string;
    start: string;
    end: string;
    duration: string;
    selfTime: string;
    childTime: string;
    opDelta: string;
    criticalPath: string;
    yes: string;
    no: string;
    attributes: string;
    noAttributes: string;
    zoomIn: string;
    dependsOn: string;
  };
  table: {
    operation: string;
    service: string;
    count: string;
    baseTotal: string;
    candTotal: string;
    deltaTotal: string;
    deltaSelf: string;
    p95Delta: string;
    cp: string;
    status: string;
    filterPlaceholder: string;
    all: string;
    regressed: string;
    improved: string;
    added: string;
    removed: string;
    noRows: string;
  };
  upload: {
    title: string;
    subtitle: string;
    baselineSlot: string;
    candidateSlot: string;
    dropHint: string;
    pastePlaceholder: string;
    formatsHint: string;
    apply: string;
    cancel: string;
    parseError: string;
    loaded: string;
  };
  methodology: {
    title: string;
    selfTimeTitle: string;
    selfTimeBody: string;
    cpTitle: string;
    cpBody: string;
    limitsTitle: string;
    limitsBody: string;
  };
  cliLabel: string;
}

export const TRANSLATIONS: Record<Locale, Translations> = {
  en: {
    tagline:
      'Compare two execution traces locally in your browser to see what got slower, what sped up, and why the critical path shifted.',
    privacyBadge: 'Parsed locally in your browser · No data leaves this device',
    uploadButton: 'Compare traces',
    sampleLabel: 'Sample pair',
    samples: {
      checkout: {
        title: 'Checkout API N+1 Query Fix',
        summary: 'OpenTelemetry OTLP · 12 sequential Postgres queries batched into 1',
      },
      rag: {
        title: 'RAG Streaming Pipeline',
        summary: 'Flat Span JSON · Parallel hybrid retrieval + prefix cache',
      },
      ci: {
        title: 'CI Monorepo Regression',
        summary: 'Chrome Trace JSON · Uncached lint + flaky E2E retry (+42%)',
      },
    },
    tabs: {
      diff: 'Diff',
      baseline: 'Baseline',
      candidate: 'Candidate',
      stats: 'Stats Table',
      markdown: 'Markdown PR Report',
    },
    summary: {
      wallTime: 'Wall Time',
      criticalPath: 'Critical Path',
      parallelism: 'Parallelism',
      spans: 'Spans',
      errors: 'Errors',
      cpShift: 'Critical Path Shift',
      entered: 'Entered',
      exited: 'Exited',
      noCpShift: 'No operation changes on the critical path.',
      added: 'added',
      removed: 'removed',
      faster: 'faster',
      slower: 'slower',
      unchanged: 'unchanged',
    },
    controls: {
      highlightCp: 'Highlight Critical Path',
      resetZoom: 'Reset Zoom',
      searchPlaceholder: 'Filter spans by name or service...',
      diffLayout: 'Layout',
      sideBySide: 'Side-by-side',
      stacked: 'Overlay',
      copyMarkdown: 'Copy Markdown',
      copied: 'Copied',
      shortcutsHint: '/ search · c critical path · r reset zoom · Esc clear',
      scaleShared: 'Shared time scale',
    },
    flamegraph: {
      baselineTitle: 'Baseline',
      candidateTitle: 'Candidate',
      emptyState: 'No spans in this trace.',
      zoomedTo: 'Zoomed',
      start: 'Start',
      duration: 'Duration',
      selfTime: 'Self',
      service: 'Service',
      deltaVsBase: 'Op delta',
      onCriticalPath: 'Critical path',
      errorStatus: 'Error',
      clickToInspect: 'Click to inspect & zoom',
      matches: 'matches',
    },
    inspector: {
      title: 'Span Inspector',
      close: 'Close',
      spanId: 'Span ID',
      parent: 'Parent',
      root: 'Root span',
      status: 'Status',
      start: 'Start',
      end: 'End',
      duration: 'Duration',
      selfTime: 'Self Time',
      childTime: 'Covered by Children',
      opDelta: 'Operation Delta',
      criticalPath: 'Critical Path',
      yes: 'Yes',
      no: 'No',
      attributes: 'Attributes',
      noAttributes: 'No attributes recorded.',
      zoomIn: 'Zoom to span',
      dependsOn: 'Depends on',
    },
    table: {
      operation: 'Operation',
      service: 'Service',
      count: 'Count',
      baseTotal: 'Base Total',
      candTotal: 'Cand Total',
      deltaTotal: 'Delta Total',
      deltaSelf: 'Delta Self',
      p95Delta: 'p95 Delta',
      cp: 'CP',
      status: 'Status',
      filterPlaceholder: 'Filter operations...',
      all: 'All',
      regressed: 'Regressed',
      improved: 'Improved',
      added: 'Added',
      removed: 'Removed',
      noRows: 'No operations match the current filter.',
    },
    upload: {
      title: 'Load Custom Trace Pair',
      subtitle: 'Drop files or paste raw JSON. Parsing runs strictly in memory inside this tab.',
      baselineSlot: 'Baseline Trace (before)',
      candidateSlot: 'Candidate Trace (after)',
      dropHint: 'Drop JSON file here or click to browse',
      pastePlaceholder: 'Or paste OTLP JSON, Chrome Trace JSON, or flat span array...',
      formatsHint: 'Supported: OpenTelemetry OTLP (resourceSpans), Chrome Trace (traceEvents), Flat Span JSON array.',
      apply: 'Analyze Diff',
      cancel: 'Cancel',
      parseError: 'Parse error',
      loaded: 'Loaded',
    },
    methodology: {
      title: 'How the analyzer works (and known trade-offs)',
      selfTimeTitle: 'Self-time via merged child intervals',
      selfTimeBody:
        'Each span’s child intervals are clipped to the parent window and merged before subtraction, so overlapping parallel children are never double-counted.',
      cpTitle: 'Exact critical path walk',
      cpBody:
        'Walks backward from the latest-ending span, attributing wall-clock segments to the latest finishing child or explicit depends_on predecessor while excluding shadowed parallel work.',
      limitsTitle: 'Limitations',
      limitsBody:
        'Distributed clock skew is clamped at zero duration with a warning, not compensated via NTP modeling. Comparing single traces shows structural shifts well but does not replace multi-run p95 benchmarks under load.',
    },
    cliLabel: 'Run the same diff in CI',
  },
  zh: {
    tagline: '在浏览器本地对比两份执行 Trace，快速定位耗时回退、优化收益以及关键路径为何转移。',
    privacyBadge: '完全在浏览器本地解析 · 数据不会离开本机',
    uploadButton: '对比自定义 Trace',
    sampleLabel: '示例对比',
    samples: {
      checkout: {
        title: 'Checkout API N+1 查询修复',
        summary: 'OpenTelemetry OTLP · 12 次串行 Postgres 查询合并为 1 次',
      },
      rag: {
        title: 'RAG 流式流水线优化',
        summary: 'Flat Span JSON · 并行混合检索 + 前缀缓存',
      },
      ci: {
        title: 'CI Monorepo 构建回退',
        summary: 'Chrome Trace JSON · 缓存失效 + E2E 抖动重试 (+42%)',
      },
    },
    tabs: {
      diff: '对比视图',
      baseline: '基线 (Baseline)',
      candidate: '候选 (Candidate)',
      stats: '统计表',
      markdown: 'Markdown PR 报告',
    },
    summary: {
      wallTime: '端到端耗时',
      criticalPath: '关键路径',
      parallelism: '并行度',
      spans: 'Span 数量',
      errors: '错误数',
      cpShift: '关键路径变化',
      entered: '新增进入',
      exited: '移出路径',
      noCpShift: '关键路径上的操作集合未发生变化。',
      added: '新增',
      removed: '移除',
      faster: '更快',
      slower: '更慢',
      unchanged: '无变化',
    },
    controls: {
      highlightCp: '高亮关键路径',
      resetZoom: '重置缩放',
      searchPlaceholder: '按名称或服务筛选 Span...',
      diffLayout: '布局',
      sideBySide: '并排对比',
      stacked: '上下叠加',
      copyMarkdown: '复制 Markdown',
      copied: '已复制',
      shortcutsHint: '/ 搜索 · c 关键路径 · r 重置缩放 · Esc 清除选中',
      scaleShared: '共享时间轴比例',
    },
    flamegraph: {
      baselineTitle: '基线 (Baseline)',
      candidateTitle: '候选 (Candidate)',
      emptyState: '该 Trace 不包含 Span。',
      zoomedTo: '已缩放',
      start: '开始',
      duration: '耗时',
      selfTime: '自身耗时',
      service: '服务',
      deltaVsBase: '操作变化',
      onCriticalPath: '位于关键路径',
      errorStatus: '错误',
      clickToInspect: '点击查看详情并缩放',
      matches: '个匹配',
    },
    inspector: {
      title: 'Span 详情',
      close: '关闭',
      spanId: 'Span ID',
      parent: '父 Span',
      root: '根 Span',
      status: '状态',
      start: '开始时间',
      end: '结束时间',
      duration: '总耗时',
      selfTime: '自身耗时',
      childTime: '子 Span 覆盖',
      opDelta: '同名操作变化',
      criticalPath: '关键路径',
      yes: '是',
      no: '否',
      attributes: '属性',
      noAttributes: '无记录属性。',
      zoomIn: '缩放到此 Span',
      dependsOn: '显式依赖',
    },
    table: {
      operation: '操作',
      service: '服务',
      count: '次数',
      baseTotal: '基线总计',
      candTotal: '候选总计',
      deltaTotal: '总耗时变化',
      deltaSelf: '自身变化',
      p95Delta: 'p95 变化',
      cp: '关键路径',
      status: '状态',
      filterPlaceholder: '筛选操作...',
      all: '全部',
      regressed: '回退',
      improved: '优化',
      added: '新增',
      removed: '移除',
      noRows: '没有符合当前筛选条件的操作。',
    },
    upload: {
      title: '加载自定义 Trace 对比',
      subtitle: '拖拽文件或粘贴原始 JSON。所有解析仅在当前标签页内存中完成。',
      baselineSlot: '基线 Trace（改动前）',
      candidateSlot: '候选 Trace（改动后）',
      dropHint: '将 JSON 文件拖到此处，或点击选择文件',
      pastePlaceholder: '或直接粘贴 OTLP JSON、Chrome Trace JSON 或扁平 Span 数组...',
      formatsHint: '支持格式：OpenTelemetry OTLP (resourceSpans)、Chrome Trace (traceEvents)、扁平 Span JSON 数组。',
      apply: '开始对比分析',
      cancel: '取消',
      parseError: '解析失败',
      loaded: '已加载',
    },
    methodology: {
      title: '算法说明与已知局限',
      selfTimeTitle: '基于区间合并的自身耗时',
      selfTimeBody: '将所有子 Span 区间裁剪至父窗口后先合并再相减，避免并行重叠子调用被重复扣除。',
      cpTitle: '精确关键路径回溯',
      cpBody: '从最晚结束的 Span 出发反向回溯，将时间片归因给最晚完成的子 Span 或显式 depends_on 前驱，自动排除被遮蔽的并行调用。',
      limitsTitle: '局限性',
      limitsBody:
        '遇到时钟偏移导致负耗时时会钳制为 0 并给出警告，不做 NTP 建模补偿。单次 Trace 对比适合定位结构变化，仍需结合压测下的多样本 p95。',
    },
    cliLabel: '在 CI 中运行同样的对比',
  },
  ja: {
    tagline:
      '2つの実行トレースをブラウザ内でローカル比較し、遅延・高速化の内訳とクリティカルパスの変化を特定します。',
    privacyBadge: 'ブラウザ内でローカル解析 · データは外部送信されません',
    uploadButton: 'トレースを比較',
    sampleLabel: 'サンプル比較',
    samples: {
      checkout: {
        title: 'Checkout API N+1 クエリ修正',
        summary: 'OpenTelemetry OTLP · 12回の逐次 Postgres クエリを1回にバッチ化',
      },
      rag: {
        title: 'RAG ストリーミング最適化',
        summary: 'Flat Span JSON · 並列ハイブリッド検索 + プレフィックスキャッシュ',
      },
      ci: {
        title: 'CI Monorepo リグレッション',
        summary: 'Chrome Trace JSON · キャッシュ無効化 + E2E リトライ (+42%)',
      },
    },
    tabs: {
      diff: '差分ビュー',
      baseline: 'ベースライン',
      candidate: '候補',
      stats: '統計テーブル',
      markdown: 'Markdown PR レポート',
    },
    summary: {
      wallTime: 'ウォール時間',
      criticalPath: 'クリティカルパス',
      parallelism: '並列度',
      spans: 'スパン数',
      errors: 'エラー',
      cpShift: 'クリティカルパスの変化',
      entered: '追加',
      exited: '離脱',
      noCpShift: 'クリティカルパス上の操作構成に変化はありません。',
      added: '追加',
      removed: '削除',
      faster: '高速化',
      slower: '低速化',
      unchanged: '変化なし',
    },
    controls: {
      highlightCp: 'クリティカルパスを強調',
      resetZoom: 'ズーム解除',
      searchPlaceholder: 'スパン名やサービス名で検索...',
      diffLayout: 'レイアウト',
      sideBySide: '左右比較',
      stacked: '上下比較',
      copyMarkdown: 'Markdown をコピー',
      copied: 'コピー済み',
      shortcutsHint: '/ 検索 · c パス強調 · r ズーム解除 · Esc 選択解除',
      scaleShared: '共通時間スケール',
    },
    flamegraph: {
      baselineTitle: 'ベースライン',
      candidateTitle: '候補',
      emptyState: 'このトレースにスパンはありません。',
      zoomedTo: 'ズーム中',
      start: '開始',
      duration: '所要時間',
      selfTime: 'セルフ',
      service: 'サービス',
      deltaVsBase: '差分',
      onCriticalPath: 'クリティカルパス',
      errorStatus: 'エラー',
      clickToInspect: 'クリックして詳細表示・ズーム',
      matches: '件一致',
    },
    inspector: {
      title: 'スパン詳細',
      close: '閉じる',
      spanId: 'スパン ID',
      parent: '親スパン',
      root: 'ルートスパン',
      status: 'ステータス',
      start: '開始',
      end: '終了',
      duration: '所要時間',
      selfTime: 'セルフ時間',
      childTime: '子スパン区間',
      opDelta: '操作の差分',
      criticalPath: 'クリティカルパス',
      yes: 'はい',
      no: 'いいえ',
      attributes: '属性',
      noAttributes: '記録された属性はありません。',
      zoomIn: 'このスパンにズーム',
      dependsOn: '依存先',
    },
    table: {
      operation: '操作',
      service: 'サービス',
      count: '回数',
      baseTotal: '基準合計',
      candTotal: '候補合計',
      deltaTotal: '合計差分',
      deltaSelf: 'セルフ差分',
      p95Delta: 'p95 差分',
      cp: 'パス',
      status: '状態',
      filterPlaceholder: '操作を絞り込み...',
      all: 'すべて',
      regressed: '遅延',
      improved: '改善',
      added: '追加',
      removed: '削除',
      noRows: '条件に一致する操作がありません。',
    },
    upload: {
      title: 'カスタムトレースを読み込む',
      subtitle: 'JSON ファイルのドロップまたは貼り付けに対応。解析はメモリ内のみで完結します。',
      baselineSlot: 'ベースライン（変更前）',
      candidateSlot: '候補（変更後）',
      dropHint: 'JSON ファイルをドロップ、またはクリックして選択',
      pastePlaceholder: 'OTLP JSON・Chrome Trace JSON・フラット配列を貼り付け...',
      formatsHint: '対応形式: OpenTelemetry OTLP (resourceSpans), Chrome Trace (traceEvents), フラット JSON 配列。',
      apply: '差分を解析',
      cancel: 'キャンセル',
      parseError: '解析エラー',
      loaded: '読み込み済み',
    },
    methodology: {
      title: '解析手法と既知の制約',
      selfTimeTitle: '区間マージによるセルフ時間算出',
      selfTimeBody:
        '子スパンの区間を親の期間にクリップし、重複をマージしてから差し引くため、並列実行された子スパンの二重減算を防ぎます。',
      cpTitle: 'クリティカルパス逆向トレース',
      cpBody:
        '最も遅く終了したスパンから遡り、最後尾の子スパンまたは明示的 depends_on 依存へ時間区間を割り当て、隠れた並列処理を除外します。',
      limitsTitle: '制約事項',
      limitsBody:
        'クロックスキューによる負の時間は警告付きで 0 ms に丸められます。単一トレース比較は構造変化の把握に有効ですが、負荷時の複数サンプル p95 計測と併用してください。',
    },
    cliLabel: 'CI で同じ差分を実行',
  },
};
