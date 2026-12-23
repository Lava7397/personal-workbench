window.__ModuleLoader__.load({
  id: '@local/personal-workbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'personal-workbench'
    const PANEL_ID = 'workbench'

    const zh = {
      title: '工作台',
      panel: '工作台',
    }
    const en = {
      title: 'Workbench',
      panel: 'Workbench',
    }

    const css = `
      .wb-panel {
        box-sizing: border-box;
        display: flex; flex-direction: column;
        width: 100%; height: 100%; min-height: 0;
        padding-top: var(--dsh-frame-top-clearance, 48px);
        background: var(--dsw-alias-bg-base, #fff);
        color: var(--dsw-alias-label-primary, #0f1115);
      }
      .wb-panel-frame {
        flex: 1; width: 100%; min-height: 0;
        display: block; border: 0;
        background: var(--dsw-alias-bg-base, #fff);
      }
    `

    function WorkbenchIcon({ size = 18, active }) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        'aria-hidden': true,
        style: { display: 'block', opacity: active ? 1 : 0.82 },
      },
        h('rect', { x: 1, y: 1, width: 22, height: 22, rx: 5, fill: '#c2402c' }),
        h('text', {
          x: 12, y: 17.5, textAnchor: 'middle',
          fill: '#fbf6ea', fontSize: 14,
          fontFamily: '"Songti SC", "STSong", serif',
        }, '记'),
      )
    }

    function WorkbenchPanel() {
      return h('div', { className: 'wb-panel' },
        h('style', null, css),
        h('iframe', {
          className: 'wb-panel-frame',
          src: '/workbench/?panel=1',
          title: '工作台',
          allow: 'clipboard-read; clipboard-write',
        }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'personal-workbench: locale')
        const t = ctx.locale.bind(NS)

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, WorkbenchPanel))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 5,
          locale: NS,
          label: () => t('panel'),
        }, WorkbenchIcon))
      },
    }
  },
})
