重复关系来自 IssueDupesLite 的 train 首批记录，保留前 50 对中两个创建事件均可核实、历史时间顺序正确、标题未直接标注重复或引用编号的 32 对。原始标题取自 ClickHouse 公共 github_events 表的 IssuesEvent/opened。样本文件只包含创建时字段与独立的答案表。检索不索引答案、关闭评论、后加标签及事后正文。缺陷定位与证据不足另用离线演示验证，报告分开统计。样本选择和候选规模会限制指标的外推范围。

数据来源见 [IssueDupesLite](https://huggingface.co/datasets/primordic/IssueDupesLite) 与 [公共 GitHub 事件](https://play.clickhouse.com/)。
