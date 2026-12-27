# Плагины

Плагины расширяют приложение без правки его кода: подключают свои правила генерации, действия, слушатели событий и сервисы для других плагинов. Редактор открывается кнопкой **«Плагины»** в верхней панели; код хранится в хранилище оболочки (в веб-версии — `localStorage`).

Архитектура вдохновлена Cordis из DeepSeek Harness: плагин объявляет зависимости через `inject`, получает общий контекст `ctx`, а всё зарегистрированное отзывается при выгрузке.

**Установка бандла:** «Плагины» → «Импорт из файла» → выберите `.js` → «Создать и применить». Импорт лишь заполняет редактор. При применении код запускается с правами страницы и сохраняется для следующих запусков. В готовом бандле не должно оставаться `import`, `export` и внешних зависимостей.

Сервисы `generator` и `hooks`, вкладка TS-типов, поиск, сравнение типов, редактор правил и сравнение спек поставляются отдельным плагином `openapi-types-plugin`. Укажите `inject: ['generator']` или `inject: ['hooks']`, если ваш плагин зависит от них. Без провайдера он ждёт; после установки стартует автоматически. Без провайдера `blocks` в представлениях — пустой массив.

## TypeScript SDK

Встроенные плагины в `plugins/` и расширения из исходников используют `definePlugin` из `@qapi/plugin-sdk`. Укажите сервисы в `inject`: их типы доступны в `apply`, а запуск откладывается до появления всех зависимостей.

```ts
import { definePlugin } from '@qapi/plugin-sdk';

export const pathPlugin = definePlugin({
  id: 'example:path',
  title: () => 'Path',
  inject: ['ui'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: 'example:path',
      title: 'Path',
      render: ({ endpoint }) => endpoint.path,
    });
  },
});
```

Передайте модуль в `createQapiApp({ host, plugins: [pathPlugin] })` из `@qapi/ui`. Это подключение при сборке, а не код для вставки в менеджер. Для установки через менеджер используйте JS-выражение ниже. Префикс `builtin:` зарезервирован для поставляемых с приложением модулей.

У вкладки `actionTitle: () => string` добавляет кнопку перехода в шапку операции. `defaultOpen: true` у панели задаёт стартовую панель, если пользователь ещё не сделал выбор.

## Формат кода

Код плагина — выражение-объект (как у хуков) или функция:

```js
({
  // Необязательно: сервисы, без которых плагин не запускается.
  inject: ['hooks'],

  apply(ctx) {
    ctx.hooks.register({
      docs(d) {
        if (!d.parts.length) return [];
        return [`${d.indent}/** ${d.parts.join(' · ')} */`];
      },
    });
  },
})
```

Можно вернуть и функцию — она считается `apply`:

```js
((ctx) => {
  ctx.storage.set('seen', 'yes');
})
```

`apply` может быть `async`; пока он не завершился, статус плагина — «запускается». После успеха — «работает», при исключении — «ошибка» с текстом. Ошибка одного плагина не мешает остальным.

## Жизненный цикл и зависимости

- Плагин запускается, когда все сервисы из `inject` доступны. Если сервиса нет — статус «ждёт сервисы: …».
- Когда сервис исчезает (плагин-провайдер выгрузили), зависящий плагин останавливается и ждёт; когда сервис появляется снова — запускается заново.
- Всё, что зарегистрировано через `ctx`, отзывается при выгрузке или перезапуске плагина. Порядок очистки — обратный порядку регистрации.
- Включение и выключение плагина в окне «Плагины» применяется сразу, без перезагрузки страницы.

## `ctx`

| Метод / свойство | Что делает |
|---|---|
| `ctx.pluginId` | id плагина в хранилище |
| `ctx.storage` | личное синхронное хранилище плагина: `get(key)`, `set(key, value)`, `remove(key)` |
| `ctx.effect(setup)` | выполняет `setup` сразу; если он вернул функцию, она вызывается при выгрузке. Возвращает функцию отзыва |
| `ctx.on(event, listener)` | подписка на событие; возвращает функцию отзыва |
| `ctx.emit(event, payload)` | отправить событие другим плагинам |
| `ctx.provide(name, value)` | предоставить сервис другим плагинам; возвращает функцию отзыва |
| `ctx.provideScoped(name, create)` | фабрика сервиса для каждого потребителя; `create(consumer)` получает его контекст, регистрации через `consumer.effect` снимаются вместе с потребителем |
| `ctx.get(name)` | получить сервис по имени (без `inject`) |
| `ctx.<service>` | тот же сервис как свойство, если он объявлен в `inject` (или уже существует) |

### Сервис `hooks`

Плагин может добавить свои правила генерации:

```js
({
  inject: ['hooks'],
  apply(ctx) {
    ctx.hooks.register({
      scalar(s) {
        if (s.type === 'integer') return 'number';
      },
    });
  },
})
```

Контракт хуков — в `HOOKS.md` репозитория `openapi-types-plugin`. Порядок применения: **плагины → активный пресет → дефолты генератора**. Первый хук, вернувший не `undefined`, побеждает. Несколько плагинов вызываются в порядке регистрации.

### Сервис `commands`

Команда появляется в списке действий в окне «Плагины»:

```js
({
  inject: ['commands'],
  apply(ctx) {
    ctx.commands.register({
      id: 'my-plugin/remember',
      title: 'Remember auto-save',
      description: 'Stores a flag in plugin storage',
      run() {
        ctx.storage.set('enabled', '1');
      },
    });
  },
})
```

`id` должен быть уникальным; префикс `builtin:` зарезервирован для приложения. `title` и `run` обязательны. Команда удаляется при выгрузке плагина.

### События приложения

| Событие | Payload |
|---|---|
| `spec/loaded` | `{ spec, source }` |
| `spec/cleared` | `{ source }` |
| `endpoint/selected` | `{ endpoint }` — выбранный эндпоинт или `null` |

```js
({
  apply(ctx) {
    ctx.effect(() => {
      const timer = setInterval(() => ctx.storage.set('tick', String(Date.now())), 1000);
      return () => clearInterval(timer);
    });

    ctx.on('endpoint/selected', ({ endpoint }) => {
      if (endpoint) ctx.storage.set('last', endpoint.id);
    });
  },
})
```

Слушатель, бросивший исключение, не мешает остальным; ошибка попадает в блок «Ошибки слушателей и очистки» в окне плагинов.

### Свои сервисы

Плагин может предоставить сервис другому плагину:

```js
// Провайдер
({
  apply(ctx) {
    ctx.provide('greeter', {
      greet: (name) => `Hello, ${name}`,
    });
  },
})
```

```js
// Потребитель
({
  inject: ['greeter'],
  apply(ctx) {
    ctx.storage.set('hello', ctx.greeter.greet('world'));
  },
})
```

## Встроенные плагины

В менеджере раскройте **«Встроенные плагины»**. Обзор, выполнение запроса и схемы можно выключить и вернуть без перезагрузки. Список зависит от возможностей оболочки. Выбор сохраняется. Установленные из файла плагины управляются отдельно.

### Пример: вкладка с кодом и кнопка экспорта

Вставьте в новый плагин, нажмите «Создать и применить», откройте эндпоинт. На вкладке **DTO** будут только DTO этой операции; имя файла для кнопки **↓** меняется в настройках плагина.

```js
({
  inject: ['ui', 'generator', 'endpoint', 'settings', 'files', 'notifications'],
  apply(ctx) {
    const config = ctx.settings.register({
      title: 'Экспорт',
      fields: [{ key: 'name', label: 'Файл', default: 'dto.ts' }],
    });
    const text = blocks => blocks.filter(b => b.kind === 'dto')
      .map(b => ctx.generator.stripComments(b.code)).join('\n\n');

    ctx.ui.registerTab({
      id: 'export/dto', title: 'DTO',
      render: ({ blocks }) => text(blocks) || 'Нет DTO',
    });
    ctx.ui.registerButton({
      id: 'export/save', icon: '↓', title: 'Сохранить DTO',
      async run() {
        const code = text(ctx.generator.blocks);
        if (!code) return ctx.notifications.show('Выберите операцию с DTO');
        await ctx.files.save(config.get('name'), code);
      },
    });
  },
})
```

### Данные приложения

Сервисы доступны сразу, в том числе если плагин включили после загрузки спеки. Читайте свойства в момент действия, а не только в `apply`. Объекты спеки, эндпоинты и блоки считайте доступными только для чтения.

| Сервис | API |
|---|---|
| `ctx.spec` | `current` (спека или `null`), `source` (строка ввода), `schemas`, `resolve('#/components/schemas/User')` (локальный JSON Pointer, одно разыменование), `await reload()` |
| `ctx.endpoint` | `list`, `current` (эндпоинт или `null`), `select(id)` открывает существующий эндпоинт и возвращает `true`, для неизвестного — `false`. Берите `id` из `list` |
| `ctx.generator` | `blocks` текущей операции, `generate(id?)` → `{ blocks, errors }` с активными хуками, `stripComments(code)`. Не вызывайте генератор из хука генерации: это рекурсия |
| `ctx.clipboard` | `await writeText(text)` |
| `ctx.files` | `await open()` → `{ name, text }` или `null`, `await save(name, text)` — через диалоги оболочки, без произвольного доступа к диску |
| `ctx.notifications` | `show(text)` — краткое уведомление |
| `ctx.theme` | `current`, `set('dark' или 'light')`, `toggle()`, `override({ '--accent': '#168a70' })`, `clearOverrides()`. Цветовые переопределения снимаются при выгрузке, переключение основной темы сохраняется |

### Интерфейс `ctx.ui`

Встроенные и пользовательские вкладки и панели регистрируются одинаково. Нужны уникальный `id` внутри категории, `title` и **одно из двух**: `component` (Vue-компонент) или `render` (синхронная функция, возвращающая текст или Vue VNode). Строка остаётся текстом, HTML не интерпретируется. Префикс `builtin:` зарезервирован. Регистрация возвращает функцию отзыва. Необязательные `order` (меньше — раньше, по умолчанию 0) и `visible()` управляют порядком и видимостью.

- `registerTab({ id, title, render({ spec, endpoint, blocks }) { ... } })` — вкладка операции. `openTab(id)` переключает вкладку. Встроенные: `builtin:overview`, `builtin:request`. После установки генератора доступна `openapi-types:types`.
- `registerOverlay({ id, title, visible, component })` — компонент поверх рабочего экрана. Задайте позиционирование в самом компоненте и возвращайте `false` из `visible()`, чтобы его размонтировать.
- `provideBlocks(() => blocks)` — единственный поставщик блоков для всех представлений. Регистрация снимается при выгрузке.
- `ctx.app` предоставляет `locale`, `managerOpen`, `typeActions`, `invoke(fn)` и общее хранилище `storage` для переноса старых настроек. Для новых данных используйте личное `ctx.storage`. `ctx.spec.recent`, `load(source, signal?)` и `errorMessage(payload)` позволяют сравнивать источники, не заменяя текущую спеку.
- `registerPanel({ id, title, visible?, render })` — боковая панель на месте схем, те же аргументы, но `spec` и `endpoint` могут быть `null`. `visible()` возвращает логическое значение. `openPanel(id)` открывает видимую панель.
- `registerButton({ id, title, icon, run })` — кнопка в шапке; `icon` — короткий текст.
- `registerTypeAction({ id, title, run({ name, code }) { ... } })` — действие рядом с копированием типа, `code` без комментариев.
- `showDialog(title, text)` — текстовый диалог.

### Интерактивный Vue-компонент

Пример добавляет вкладку с фильтром и панель со счётчиком. Фильтр сохраняется при переключении вкладок, а список обновляется при выборе другой операции.

```js
({
  inject: ['ui'],
  apply(ctx) {
    const { h, ref } = ctx.ui.vue;
    ctx.ui.registerTab({
      id: 'my/types', title: 'Фильтр DTO',
      component: {
        setup(props) {
          const query = ref('');
          return () => h('section', { style: { padding: '16px' } }, [
            h('input', {
              placeholder: 'Имя DTO',
              value: query.value,
              onInput: event => { query.value = event.target.value; },
            }),
            h('ul', props.blocks
              .filter(b => b.kind === 'dto' && b.name?.toLowerCase().includes(query.value.toLowerCase()))
              .map(b => h('li', { key: b.name }, b.name))),
            h('button', { onClick: () => ctx.ui.openPanel('my/count') }, 'Статистика'),
          ]);
        },
      },
    });
    ctx.ui.registerPanel({
      id: 'my/count', title: 'Статистика',
      render: ({ blocks }) => h('strong', `DTO: ${blocks.filter(b => b.kind === 'dto').length}`),
    });
  },
})
```

- `ctx.ui.vue` предоставляет `h`, `ref`, `shallowRef`, `reactive`, `computed`, `watch`, `watchEffect`, `onMounted`, `onUnmounted`, `nextTick`, `defineComponent`. Используйте `setup` и render-функции: компилятора строковых Vue-шаблонов в браузерной сборке нет.
- Компонент получает реактивные `spec`, `endpoint`, `blocks`, `active`, `sessionSource` и для панели `close()`. Можно объявить свой список `props`. В панели `endpoint` и `spec` могут быть `null`. Опция `frameless: true` убирает стандартную рамку панели и её заголовок.
- Вкладка монтируется при первом открытии. При переходе на соседнюю вкладку компонент остаётся смонтированным, `active` становится `false`. Закрытие панели, скрытие через `visible()`, отключение или замена плагина размонтируют соответствующий компонент. Очищайте ресурсы компонента в `onUnmounted`, ресурсы всего плагина — через `ctx.effect`.
- Для простого `render` не создавайте состояние внутри функции отрисовки. Для интерактивного состояния с собственным жизненным циклом выбирайте `component`.

### Настройки

`ctx.settings.register({ id?, title, description?, fields })` добавляет секцию в менеджер. У поля обязательны `key`, `label`; `type` — `text` по умолчанию, `textarea`, `number`, `boolean` или `select`. Для чисел есть `min`, `max`, `step`; для списка — `options` из строк или `{ label, value }`. Начальное значение — `default`.

Возвращённая регистрация поддерживает `get(key)`, `set(key, value)`, `reset()`, `subscribe((values, key) => ...)` и реактивное `values`. Вызов регистрации как функции снимает секцию. Для нескольких секций задавайте разные `id`. Значения сохраняются в личном хранилище плагина.

### Запросы

`ctx.request` доступен в оболочках с Try it. `before` и `after` выполняются по порядку, поддерживают `async`: измените переданную копию или верните новый объект. Исключение пропускает преобразование, **не отменяет отправку**. При наличии сессии оболочки смена origin в `before` игнорируется.

```js
({
  inject: ['request', 'notifications'],
  apply(ctx) {
    ctx.request.before(req => {
      req.headers['X-Client'] = 'OpenAPI Tools';
    });
    ctx.request.after((result, req) => {
      if (result.ok) ctx.notifications.show(`${req.method} · ${result.status}`);
    });
  },
})
```

`await ctx.request.send({ url, method, headers, body? })` идёт через ту же цепочку, что и Try it. Не вызывайте его внутри перехватчиков. Тело — строка; результат — `{ ok: true, status, statusText, headers, body, truncated, durationMs }` или `{ ok: false, code, params? }`. Плагины могут читать и менять заголовки и тела запросов и ответов.

## Ограничения

- В веб-версии код плагина исполняется в странице через `new Function`, как и хуки. Он имеет доступ ко всему, что доступно странице. Запускайте только свой код.
- Плагины — локальные фрагменты кода, а не npm-пакеты: устанавливать зависимости и импортировать модули нельзя. Это сознательное упрощение для веб-версии; формат и менеджер плагинов можно расширять по мере необходимости.
- Хранилище плагина — обычное хранилище оболочки; не кладите туда секреты.
- `showDialog` остаётся текстовым. Для интерактивного интерфейса используйте вкладки и панели. Не передавайте содержимое спеки через `innerHTML`: выводите строки как текстовые дочерние элементы `h`.
