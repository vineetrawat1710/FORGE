import { api } from '../api'

export const WORKSPACE_CHANGED_EVENT = 'forge:workspace-changed'

const test = (lines: string[]) => [{ listen: 'test', script: { type: 'text/javascript', exec: lines } }]
const get = (name: string, path: string, tests: string[]) => ({
  name, request: { method: 'GET', url: { raw: `{{base_url}}${path}` } }, event: test(tests),
})

/** A small working collection (JSONPlaceholder, a free test API) with folders, tests and a folder-level test. */
const SAMPLE = {
  info: { name: 'Sample: JSONPlaceholder', description: 'A free test API. Try sending, running and the folders.', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  variable: [{ key: 'base_url', value: 'https://jsonplaceholder.typicode.com' }],
  item: [
    {
      name: 'Users',
      description: 'Every request in this folder also runs the folder test.',
      event: test(["pm.test('Answers with JSON', () => pm.response.to.be.json)"]),
      item: [
        get('List users', '/users', ["pm.test('Status is 200', () => pm.response.to.have.status(200))", "pm.test('Has 10 users', () => pm.expect(pm.response.json()).to.have.lengthOf(10))"]),
        get('Get user', '/users/1', ["pm.test('Status is 200', () => pm.response.to.have.status(200))", "pm.test('User has an email', () => pm.expect(pm.response.json().email).to.include('@'))"]),
      ],
    },
    {
      name: 'Posts',
      item: [
        get('Posts of user 1', '/posts?userId=1', ["pm.test('Status is 200', () => pm.response.to.have.status(200))"]),
        {
          name: 'Create post',
          request: {
            method: 'POST', url: { raw: '{{base_url}}/posts' },
            header: [{ key: 'Content-Type', value: 'application/json' }],
            body: { mode: 'raw', raw: JSON.stringify({ title: 'Hello', body: 'From Forge', userId: 1 }, null, 2), options: { raw: { language: 'json' } } },
          },
          event: test(["pm.test('Created', () => pm.response.to.have.status(201))"]),
        },
      ],
    },
    get('Get todo', '/todos/1', ["pm.test('Status is 200', () => pm.response.to.have.status(200))"]),
  ],
}

/** Imports the sample and tells the workspace to reload. Returns the new collection's id. */
export async function addSampleCollection(): Promise<string | null> {
  const summary = await api.imports.postman({ content: JSON.stringify(SAMPLE) }) as { collection_id?: string | null }
  window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT))
  return summary?.collection_id || null
}
