/**
 * Русский словарь — источник истины по набору ключей: en.ts типизируется по нему
 * (см. types.ts), поэтому забытый ключ становится ошибкой компиляции, а не пустой
 * строкой в интерфейсе.
 *
 * Сообщения с подстановкой — функции, а не шаблоны с {name}: так параметры
 * проверяются типами и отдельный форматтер не нужен.
 *
 * Переводится только наш текст. Данные, пришедшие извне (statusText от бэкенда,
 * message от Node или движка JS), подставляются как есть — переводится лишь
 * рамка предложения вокруг них.
 */
export const ru = {
  // ---------------------------------------------------------------- строка источника
  'spec.placeholder': 'Путь к файлу (C:\\specs\\api.json) или URL (http://backend/v3/api-docs)',
  'spec.namePlaceholder': 'Название спеки',
  'spec.saveName': 'Сохранить название',
  'spec.cancel': 'Отмена',
  'spec.rename': 'Переименовать',
  'spec.setName': 'Задать название',
  'spec.forget': 'Убрать из истории',
  'spec.untitled': 'Спека',
  'load.loading': 'Загрузка…',
  'load.refresh': 'Обновить',
  'load.load': 'Загрузить',
  // Строка статуса во время загрузки: подставляется сам источник — он данные
  // пользователя, переводится только рамка вокруг него.
  'load.status': (p: { source: string }) => `Загрузка ${p.source}…`,
  'load.progress': 'Идёт загрузка спеки',
  'rules.open': 'Правила генерации типов',
  'theme.light': 'Светлая тема',
  'theme.dark': 'Тёмная тема',
  'locale.switch': 'Сменить язык интерфейса',

  // ---------------------------------------------------------------- авторизация
  // Пробелы по краям несущие: Vue схлопывает пробелы вокруг {{ }}, а фраза
  // склеивается из двух ключей вокруг литерального <code>Cookie</code>.
  'auth.login': 'Войти ↗',
  'auth.hintBefore': ' — после входа скопируйте заголовок ',
  'auth.hintAfter': ' из DevTools → Network → любой запрос к Swagger и вставьте сюда.',
  'auth.storageWeb': 'Кука хранится только в памяти дев-сервера до его перезапуска.',
  'auth.storageVscode': 'Кука хранится в защищённом хранилище VSCode.',
  'auth.cookiePlaceholder': 'KEYCLOAK_SESSION=...; JSESSIONID=...',
  'auth.submit': 'Сохранить и повторить',

  // ---------------------------------------------------------------- список эндпоинтов
  'endpoints.search': 'Поиск: /users/{id}, operationId…',
  'endpoints.empty': 'Загрузите спеку, чтобы увидеть эндпоинты',
  'endpoints.loading': 'Загружаем спеку…',
  'endpoints.notFound': 'Ничего не найдено',
  'endpoints.collapse': 'Свернуть список эндпоинтов',
  'endpoints.expand': 'Показать список эндпоинтов',

  // ---------------------------------------------------------------- вкладки эндпоинтов
  'tabs.label': 'Вкладки эндпоинтов',
  'tabs.close': 'Закрыть вкладку',
  'tabs.pin': 'Закрепить',
  'tabs.unpin': 'Открепить',
  'tabs.menuLabel': 'Действия с вкладкой',
  'tabs.menuClose': 'Закрыть',
  'tabs.closeOthers': 'Закрыть остальные',
  'tabs.closeRight': 'Закрыть справа',
  'tabs.closeAll': 'Закрыть все',

  // ---------------------------------------------------------------- вывод типов
  'output.empty': 'Выберите эндпоинт слева — здесь появятся TS-типы',
  // Есть блоки, но кода в них нет: у эндпоинта одни ответы без тела
  'output.noTypes': 'Нет TS-типов для этого эндпоинта',
  'output.copyAllTitle': 'Копирует весь код без комментариев',
  'output.copyAll': 'Копировать всё',
  'output.copied': 'Скопировано ✓',
  'output.copyOneTitle': 'Копирует этот тип без комментариев',
  'output.copy': 'Копировать',
  'output.compareTitle': 'Сравнить с вашим типом из кода',
  'output.compare': 'Сравнить',
  // Названия секций вывода. Ключи резолвятся через карту SECTION_KEY в TypeOutput —
  // забытая категория ловится tsc, а не пустым заголовком в интерфейсе.
  'output.sectionPath': 'Path-параметры',
  'output.sectionQuery': 'Query-параметры',
  'output.sectionBody': 'Тело запроса',
  'output.sectionResponse': 'Ответы',
  'output.sectionDto': 'DTO',
  // Подписи к метаданным блока. Сами значения (статус, описание, тип контента)
  // приходят из спеки и не переводятся — переводится только рамка вокруг них.
  'output.copyPathTitle': 'Скопировать путь эндпоинта',
  'output.noResponseBody': 'без тела',
  'output.contentType': 'Тип контента, по которому сгенерирован тип',
  'output.contentTypeOthers': (p: { list: string }) =>
    `Тип сгенерирован по этому типу контента. Также объявлены: ${p.list}`,
  'output.contentTypeMore': (p: { count: number }) => `+${p.count}`,
  'output.copySection': 'Копировать секцию',
  'output.copySectionTitle': 'Копирует все типы секции без комментариев',
  'output.toggleSection': 'Свернуть / развернуть секцию',
  'output.toggleBlock': 'Свернуть / развернуть тип',
  'outline.toggle': 'Карта типов',
  'outline.filter': 'Фильтр по имени типа',
  'outline.notFound': 'Нет типов',
  'output.resize': 'Потяните, чтобы изменить ширину; до упора влево — свернуть',
  'output.findPlaceholder': 'Найти в типах',
  'output.findPrev': 'Предыдущее совпадение (Shift+Enter)',
  'output.findNext': 'Следующее совпадение (Enter)',
  'output.findClose': 'Закрыть поиск (Esc)',
  'output.findNoResults': 'Нет совпадений',
  'output.findScopeClear': 'Искать во всём выводе',
  'output.findScope': (p: { name: string }) => `в ${p.name}`,
  // Параметризован, хотя «3 / 17» выглядит нейтрально: захардкоженный формат в
  // шаблоне был бы пользовательской строкой в компоненте, а перевод может захотеть «3 из 17».
  'output.findCounter': (p: { current: number; total: number }) => `${p.current} / ${p.total}`,
  'output.generationError': (p: { message: string }) => `// Ошибка генерации: ${p.message}`,

  // ---------------------------------------------------------------- сравнение типов
  'diff.copyName': 'Скопировать название типа',
  'diff.resize': 'Потяните, чтобы изменить ширину',
  'diff.modeFields': 'По полям',
  'diff.modeLines': 'Diff',
  'diff.close': 'Закрыть',
  'diff.inputPlaceholder': 'Вставьте сюда ваш тип из кода (interface или type)',
  'diff.hintEmpty': 'Слева — ваш тип, здесь появится дифф',
  'diff.hintUnparsed': 'Не удалось распознать тип — вставьте interface, type или объектный литерал',
  'diff.hintSpecUnparsed': 'Тип из спеки не удалось разобрать для сравнения',
  'diff.equal': 'Типы совпадают',
  'diff.different': 'Есть отличия',
  'diff.missing': 'есть в спеке, отсутствует у вас',
  'diff.extra': 'есть у вас, нет в спеке',
  'diff.optional': 'необязательное (?)',
  'diff.required': 'обязательное',
  'diff.typeMismatch': (p: { expected: string; actual: string }) =>
    `в спеке: ${p.expected} · у вас: ${p.actual}`,
  'diff.optionalityMismatch': (p: { expected: string; actual: string }) =>
    `в спеке ${p.expected}, у вас ${p.actual}`,

  // ---------------------------------------------------------------- сравнение версий спеки
  'specdiff.open': 'Сравнить две версии спеки',
  'specdiff.title': 'Сравнение версий спеки',
  'specdiff.old': 'Было (A)',
  'specdiff.new': 'Стало (B)',
  'specdiff.compare': 'Сравнить',
  'specdiff.comparing': 'Сравниваем…',
  'specdiff.close': 'Закрыть',
  'specdiff.required': 'Укажите обе версии спеки',
  'specdiff.hintEmpty': 'Укажите две версии спеки и нажмите «Сравнить»',
  'specdiff.noChanges': 'Изменений типов нет',
  'specdiff.added': 'Добавлено',
  'specdiff.removed': 'Удалено',
  'specdiff.changed': 'Изменено',
  'specdiff.unchanged': 'Без изменений',

  // ---------------------------------------------------------------- редактор правил
  'hooks.duplicate': 'Дублировать',
  'hooks.duplicateTitle': 'Дублировать пресет',
  'hooks.rename': 'Переименовать',
  'hooks.delete': 'Удалить',
  'hooks.deleteTitle': 'Удалить пресет',
  'hooks.close': 'Закрыть',
  'hooks.title': 'Правила генерации (JavaScript)',
  'hooks.loadFile': 'Из файла',
  'hooks.loadFileTitle': 'Загрузить правила из .js-файла новым пресетом',
  'hooks.saveFile': 'В файл',
  'hooks.saveFileTitle': 'Сохранить код пресета в .js-файл',
  'hooks.presetFromFile': 'Правила из файла',
  'hooks.codePlaceholder':
    'Пусто — работают правила по умолчанию. Доступные хуки: field, scalar, typeName, declaration, docs.',
  'hooks.builtinNote': 'Встроенный пресет: первая правка создаст вашу копию.',
  'hooks.preview': 'Предпросмотр',
  'hooks.previewEmpty': 'Выберите эндпоинт в списке — здесь появится результат с вашими правилами',
  'hooks.copy': 'Копировать',

  // ---------------------------------------------------------------- имена пресетов
  'preset.classic.name': 'Классический TS (по умолчанию)',
  'preset.minimal.name': 'Без комментариев',
  'preset.modifiedSuffix': (p: { name: string }) => `${p.name} (изменённый)`,
  'preset.copySuffix': (p: { name: string }) => `${p.name} (копия)`,

  // ---------------------------------------------------------------- ошибки компиляции хуков
  'hooks.compileFailed': (p: { message: string }) => `Ошибка в коде: ${p.message}`,
  'hooks.notAnObject': 'Код должен возвращать объект с методами-хуками',
  'hooks.notAFunction': (p: { name: string }) => `Хук "${p.name}" должен быть функцией`,
  'hooks.unknownKeys': (p: { keys: string; known: string }) =>
    `Неизвестные хуки: ${p.keys}. Доступны: ${p.known}`,

  // ---------------------------------------------------------------- плагины
  'plugins.open': 'Плагины',
  'plugins.builtin': 'Встроенные плагины',
  'plugins.title': 'Плагины приложения',
  'plugins.close': 'Закрыть',
  'plugins.new': 'Новый плагин',
  'plugins.untitled': 'Без названия',
  'plugins.namePlaceholder': 'Название плагина',
  'plugins.code': 'Код плагина (JavaScript)',
  'plugins.help':
    'Запускайте только доверенный код: у плагина есть доступ к странице и данным спеки. Включённые плагины запускаются при открытии приложения.',
  'plugins.empty': 'Плагинов пока нет',
  'plugins.selectHint': 'Выберите плагин слева или создайте новый',
  'plugins.save': 'Сохранить и применить',
  'plugins.create': 'Создать и применить',
  'plugins.delete': 'Удалить',
  'plugins.confirmDelete': 'Нажмите ещё раз, чтобы удалить',
  'plugins.enable': 'Включить плагин',
  'plugins.disable': 'Выключить плагин',
  'plugins.status.disabled': 'выключен',
  'plugins.status.idle': 'ожидает',
  'plugins.status.starting': 'запускается',
  'plugins.status.active': 'работает',
  'plugins.status.failed': 'ошибка',
  'plugins.depsMissing': (p: { names: string }) => `ждёт сервисы: ${p.names}`,
  'plugins.applyFailed': (p: { message: string }) => `Ошибка выполнения: ${p.message}`,
  'plugins.commands': 'Действия плагинов',
  'plugins.noCommands': 'Нет доступных действий',
  'plugins.commandFailed': (p: { message: string }) => `Действие завершилось ошибкой: ${p.message}`,
  'plugins.runtimeErrors': 'Ошибки слушателей и очистки',
  'plugins.compileFailed': (p: { message: string }) => `Ошибка в коде плагина: ${p.message}`,
  'plugins.invalidDefinition': 'Код плагина должен вернуть объект или функцию',
  'plugins.missingApply': 'У плагина должна быть функция apply(ctx)',
  'plugins.badInject': 'inject должен быть массивом строк — имён сервисов',
  'plugins.settings.reset': 'Сбросить',
  'plugins.settings.resetTitle': 'Сбросить к значениям по умолчанию',
  'plugins.themeOverrides': 'Переопределения палитры',
  'plugins.themeOverrides.reset': 'Снять переопределение',
  'plugins.themeOverrides.resetAll': 'Сбросить все',

  // ---------------------------------------------------------------- документация операции
  'docs.views': 'Режим просмотра',
  'docs.overview': 'Обзор',
  'docs.types': 'TS-типы',
  'docs.empty': 'Выберите эндпоинт в списке слева',
  'docs.emptyOverview': 'Для эндпоинта нет описания контракта',
  'docs.pathParams': 'Path-параметры',
  'docs.queryParams': 'Query-параметры',
  'docs.headerParams': 'Header-параметры',
  'docs.cookieParams': 'Cookie-параметры',
  'docs.requestBody': 'Тело запроса',
  'docs.responses': 'Ответы',
  'docs.deprecated': 'Эндпоинт помечен устаревшим',
  'docs.required': 'обязательный',
  'docs.noContent': 'без тела',
  'docs.schema': 'Схема',
  'docs.schemas': 'Схемы',
  'docs.schemasFilter': 'Поиск по имени схемы',
  'docs.schemasNotFound': 'Схемы не найдены',
  'docs.closePanel': 'Закрыть панель',
  'docs.resizePanel': 'Потяните, чтобы изменить ширину панели',
  'docs.schemaMissing': 'Схема не указана',
  'docs.schemaRecursive': 'Рекурсивная ссылка',
  'docs.schemaUnresolved': 'Не удалось разрешить ссылку',
  'docs.toggleSchemaNode': 'Развернуть / свернуть поле',
  'docs.columnName': 'Имя',
  'docs.columnType': 'Тип',
  'docs.tryIt': 'Попробовать',
  'docs.operationId': 'operationId',
  'docs.copyOperationId': 'Скопировать operationId',
  'docs.example': 'Пример',
  'docs.copyExample': 'Копировать пример',
  'docs.readOnly': 'только чтение',
  'docs.defaultValue': (p: { value: string }) => `по умолчанию ${p.value}`,
  'docs.exampleValue': (p: { value: string }) => `пример ${p.value}`,
  'docs.constraintMin': (p: { value: string }) => `≥ ${p.value}`,
  'docs.constraintMax': (p: { value: string }) => `≤ ${p.value}`,
  'docs.constraintExclusiveMin': (p: { value: string }) => `> ${p.value}`,
  'docs.constraintExclusiveMax': (p: { value: string }) => `< ${p.value}`,
  'docs.constraintMultipleOf': (p: { value: string }) => `кратно ${p.value}`,
  'docs.constraintMinLength': (p: { value: string }) => `длина ≥ ${p.value}`,
  'docs.constraintMaxLength': (p: { value: string }) => `длина ≤ ${p.value}`,
  'docs.constraintPattern': (p: { value: string }) => `шаблон ${p.value}`,
  'docs.constraintMinItems': (p: { value: string }) => `элементов ≥ ${p.value}`,
  'docs.constraintMaxItems': (p: { value: string }) => `элементов ≤ ${p.value}`,
  'docs.constraintUnique': 'уникальные элементы',

  // ---------------------------------------------------------------- Try it
  'request.title': 'Выполнить запрос',
  'request.send': 'Отправить',
  'request.sendTitle': 'Отправить запрос (Shift+Enter)',
  'request.sending': 'Отправляем…',
  'request.loginUrl': 'Адрес страницы входа',
  'request.login': 'Войти',
  'request.logout': 'Сбросить сессию',
  'request.loginHint': 'Войдите в открывшемся окне, затем закройте его.',
  'request.loginFailed': 'Не удалось открыть страницу входа. Проверьте адрес HTTP или HTTPS.',
  'request.logoutFailed': 'Не удалось сбросить сессию.',
  'request.sessionCleared': 'Сессия для этой спеки сброшена.',
  'request.body': 'Тело',
  'request.headers': 'Заголовки',
  'request.duration': 'Время',
  'request.contentType': 'Тип тела',
  'request.emptyBody': 'Пустое тело ответа',
  'request.truncated': 'Ответ обрезан: превышен лимит размера',
  'request.noServer': 'В спеке не указан servers — отправить запрос некуда',
  'request.copyBody': 'Копировать тело',
  'request.copyBodyTitle': 'Копирует тело ответа',
  'request.formatJson': 'Форматировать JSON',
  'request.formatJsonTitle': 'Форматировать JSON (Alt+Shift+F)',
  'request.invalidJsonBody': 'Не удалось отформатировать: проверьте синтаксис JSON',
  'request.bodySuggestions': 'Подсказки по схеме',

  // ---------------------------------------------------------------- ошибки загрузки спеки
  'error.source.required': 'Укажите путь к JSON-файлу спеки или URL',
  'error.source.empty': 'Не указан источник спеки',
  'error.source.notJson': 'Содержимое по этому источнику — не валидный JSON',
  'error.source.serverStatus': (p: { status: number; statusText: string }) =>
    `Сервер спеки ответил ${p.status} ${p.statusText}`,
  'error.source.timeout': (p: { seconds: number }) =>
    `Источник не ответил за ${p.seconds} с — запрос отменён`,
  'error.source.aborted': 'Загрузка отменена',
  'error.source.needsAuth': 'Источник требует авторизации',
  'error.source.needsAuthHtml': 'Источник вернул HTML вместо JSON — похоже, требуется авторизация',
  'error.source.notJsonResponse':
    'Сервер вернул не JSON. Если открыта статическая сборка — запустите npm run dev или npm run preview',
  'error.source.httpError': (p: { status: number; statusText: string }) =>
    `Ошибка загрузки (${p.status} ${p.statusText})`,
  'error.source.badOrigin': 'Некорректный origin',
  'error.source.badRequestBody': 'Некорректное тело запроса',
  'error.source.cookieSaveFailed': 'Не удалось сохранить куку',
  'error.host.timeout': 'Расширение не ответило вовремя',
  'error.spec.swaggerUnsupported': (p: { version: string }) =>
    `Формат Swagger ${p.version} не поддерживается — нужна спека OpenAPI 3.x`,
  'error.spec.notOpenApi': 'Это не похоже на OpenAPI-спеку: нет поля "openapi"',
  'error.request.badRequest': 'Некорректный запрос',
  'error.request.timeout': (p: { seconds: number }) => `Целевой сервер не ответил за ${p.seconds} с`,
  // сообщение движка или системы — показываем как есть
  'error.request.network': (p: { message: string }) => p.message,
  'error.request.tooLargeBody': 'Тело запроса или ответа слишком велико',
  // сообщение от системы или движка — показываем как есть
  'error.technical': (p: { message: string }) => p.message,
} as const;
