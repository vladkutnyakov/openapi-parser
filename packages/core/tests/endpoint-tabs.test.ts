import { describe, expect, it } from 'vitest';
import {
  closeEndpointTab,
  closeEndpointTabs,
  moveEndpointTab,
  openEndpointTab,
  orderEndpointTabs,
  parseOpenTabs,
  pruneEndpointTabs,
  serializeOpenTabs,
} from '../src/endpoint-tabs';

describe('openEndpointTab', () => {
  it('добавляет новую вкладку в конец и не дублирует существующую', () => {
    expect(openEndpointTab(['get /a'], 'post /b')).toEqual(['get /a', 'post /b']);
    expect(openEndpointTab(['get /a', 'post /b'], 'get /a')).toEqual(['get /a', 'post /b']);
  });

  it('не мутирует исходный массив', () => {
    const source = ['get /a'];
    openEndpointTab(source, 'post /b');
    expect(source).toEqual(['get /a']);
  });
});

describe('closeEndpointTab', () => {
  it('закрытие неактивной вкладки не меняет активную', () => {
    expect(closeEndpointTab(['a', 'b', 'c'], 'b', 'a')).toEqual({ ids: ['a', 'c'], activeId: 'a' });
  });

  it('закрытие активной вкладки активирует правую соседнюю', () => {
    expect(closeEndpointTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ ids: ['a', 'c'], activeId: 'c' });
  });

  it('у последней вкладки активируется левая соседняя', () => {
    expect(closeEndpointTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ ids: ['a', 'b'], activeId: 'b' });
  });

  it('закрытие последней вкладки очищает выбор', () => {
    expect(closeEndpointTab(['a'], 'a', 'a')).toEqual({ ids: [], activeId: '' });
  });

  it('неизвестный id возвращает состояние без изменений', () => {
    expect(closeEndpointTab(['a'], 'x', 'a')).toEqual({ ids: ['a'], activeId: 'a' });
  });
});

describe('parseOpenTabs / serializeOpenTabs', () => {
  it('переживает round-trip', () => {
    const ids = ['get /a', 'post /b'];
    expect(parseOpenTabs(serializeOpenTabs(ids))).toEqual(ids);
  });

  it('битое значение, не-массив и мусорные элементы дают чистый список', () => {
    expect(parseOpenTabs(null)).toEqual([]);
    expect(parseOpenTabs('')).toEqual([]);
    expect(parseOpenTabs('{')).toEqual([]);
    expect(parseOpenTabs('{"a":1}')).toEqual([]);
    expect(parseOpenTabs('["get /a", 1, "", null, "get /a", "post /b"]')).toEqual(['get /a', 'post /b']);
  });
});

describe('moveEndpointTab', () => {
  it('переносит вкладку вперёд и назад', () => {
    expect(moveEndpointTab(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveEndpointTab(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });

  it('перенос на место самого себя и некорректные индексы ничего не меняют', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveEndpointTab(ids, 1, 1)).toEqual(ids);
    expect(moveEndpointTab(ids, -1, 1)).toEqual(ids);
    expect(moveEndpointTab(ids, 0, 3)).toEqual(ids);
    expect(ids).toEqual(['a', 'b', 'c']);
  });
});

describe('orderEndpointTabs', () => {
  it('ставит закреплённые слева, сохраняя порядок внутри групп', () => {
    expect(orderEndpointTabs(['a', 'b', 'c', 'd'], ['c', 'a'])).toEqual(['a', 'c', 'b', 'd']);
  });

  it('игнорирует закреплённые id, которых нет в списке, и не мутирует исходный', () => {
    const ids = ['a', 'b'];
    expect(orderEndpointTabs(ids, ['ghost', 'b'])).toEqual(['b', 'a']);
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('closeEndpointTabs', () => {
  it('others оставляет только целевую вкладку', () => {
    expect(closeEndpointTabs(['a', 'b', 'c'], 'b', 'others')).toEqual(['b']);
  });

  it('right оставляет всё до целевой включительно', () => {
    expect(closeEndpointTabs(['a', 'b', 'c', 'd'], 'b', 'right')).toEqual(['a', 'b']);
    expect(closeEndpointTabs(['a', 'b'], 'b', 'right')).toEqual(['a', 'b']);
    expect(closeEndpointTabs(['a', 'b'], 'ghost', 'right')).toEqual(['a', 'b']);
  });

  it('all закрывает всё', () => {
    expect(closeEndpointTabs(['a', 'b', 'c'], 'b', 'all')).toEqual([]);
  });
});

describe('pruneEndpointTabs', () => {
  it('оставляет только существующие в спеке эндпоинты', () => {
    expect(pruneEndpointTabs(['get /a', 'get /old', 'post /b'], ['get /a', 'post /b'])).toEqual([
      'get /a',
      'post /b',
    ]);
  });
});
