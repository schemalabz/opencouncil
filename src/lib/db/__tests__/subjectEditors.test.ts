import { withoutEditorIds } from '@/lib/db/types/subjectEditors';

describe('withoutEditorIds', () => {
    it('takes the ids off the subject and off the subject it was discussed in', () => {
        const row = { id: 's1', createdById: 'u1', editedById: 'u2', discussedIn: { id: 's2', createdById: 'u1', editedById: null } };
        expect(withoutEditorIds(row)).toEqual({ id: 's1', discussedIn: { id: 's2' } });
        expect(withoutEditorIds({ ...row, discussedIn: null })).toEqual({ id: 's1', discussedIn: null });
    });
});
