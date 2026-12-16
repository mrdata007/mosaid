import { expect, it } from 'vitest';
import { projectTaskTitle } from '../src/agent/task-request.js';

const fr = 'Crée une tâche "Mesurer les portes" dans ce projet';
it.each([
  [fr, 'Mesurer les portes'],
  ['Ajoute la tâche "Pose 2" pour ce projet.', 'Pose 2'],
  ['أنشئ مهمة "قياس الأبواب" في هذا المشروع', 'قياس الأبواب'],
  ['أضف مهمة "التركيب" لهذا المشروع', 'التركيب'],
  ['زيد ليا مهمة "قياس الباب" فهاد المشروع', 'قياس الباب'],
] as const)('uses a literal title (%#)', (message, title) => {
  expect(projectTaskTitle(message)).toBe(title);
});
it.each([fr + ' demain', fr + ' pour Samir', 'Ne ' + fr, fr + '\n', fr + '\u202e',
  fr.replace('portes', 'portes٢'), fr.replace('portes', 'portes" et "autre'),
  fr.replace('Mesurer', ' Mesurer'), fr.replace('Mesurer', 'x'.repeat(121)),
  fr.replace('ce projet', 'le projet Atlas'), fr.replace('Mesurer', 'https://x'),
])('rejects malformed or expanded task requests (%#)', message => {
  expect(projectTaskTitle(message)).toBeNull();
});
