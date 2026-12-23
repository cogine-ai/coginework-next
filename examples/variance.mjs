/**
 * @type {import('../src/host/extensions/plugins.ts').PluginFactory}
 * Only load trusted local code with --plugin.
 */
export default function variance({ defineTool, schema: { obj, int }, output }) {
  return {
    api: 1,
    id: 'finance',
    version: '1.0.0',
    effect: 'read',
    description: '核对实际金额与预算的差异，输入单位为分。',
    tools: [
      defineTool({
        name: 'variance',
        description: '计算预算差异，返回超支或结余的分数和百分比。',
        parameters: obj({
          budget: int({ minimum: 1, maximum: 1_000_000_000_000 }),
          actual: int({ minimum: 0, maximum: 1_000_000_000_000 }),
        }),
        replay: 'safe',
        async execute({ budget, actual }) {
          const delta = actual - budget
          return output(
            `${delta > 0 ? '超支' : delta < 0 ? '结余' : '持平'} ${Math.abs(delta)} 分，偏差 ${((100 * delta) / budget).toFixed(2)}%`,
          )
        },
      }),
    ],
  }
}
