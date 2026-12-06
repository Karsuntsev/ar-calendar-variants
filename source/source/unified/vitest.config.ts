// Конфиг юнит-тестов (vitest). Тесты — только у чистых модулей с высокой ценой
// ошибки (геометрия привязки, валидаторы импорта, вложения, вход портала); сцена
// three.js, DOM-панели и AR-пайплайн проверяются руками на телефоне.
//
// Наборы тестов:
//   tests/unit/*.test.ts — модули src/ (план привязки) и scripts/lib/*.mjs
// Модули скриптов — обычный JS без типов, поэтому тесты (TS) импортируют их как
// есть, без проверки типов со стороны tsc.
import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        include: [
            'tests/unit/marker-pose-filter.test.ts',
            'tests/unit/plan-alignment-math.test.ts',
            'tests/unit/assembly-selection.test.ts',
            'tests/unit/calendar-artwork-frame.test.ts',
        ],
        environment: 'node',
    },
})
