// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach, expect, test, vi} from 'vitest';
import PosPayment from './PosPayment';

const state=vi.hoisted(()=>({user:{role:'admin',id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},request:vi.fn()}));
vi.mock('@/lib/AuthContext',()=>({useAuth:()=>({user:state.user})}));
vi.mock('react-router-dom',()=>({
  Link:({children,onClick})=><a href="#" onClick={onClick}>{children}</a>,
  useLocation:()=>({search:'',state:null}),
}));
vi.mock('@/api/supabaseClient',()=>({supabase:{}}));
vi.mock('@/payments/posPayments',()=>({
  posPendingKey:'pelecard.posPending.v1',
  posPendingKeyForActor:actorId=>actorId?'pelecard.posPending.v1.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':null,
  posCheckoutRequestKey:(_id,_cart,savedRaw)=>JSON.parse(savedRaw||'null')?.requestKey||'22222222-2222-4222-8222-222222222222',
  requestPosPayment:(...args)=>state.request(...args),
  redirectPosPayment:vi.fn(),
  posPaymentErrorMessage:()=>'',
}));
vi.mock('@/payments/orderPayments',()=>({validOrderId:value=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value||'')}));

afterEach(()=>{cleanup();sessionStorage.clear();state.request.mockReset();state.user={role:'admin',id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};});

test('a paid walk-in sale shows the official Payper print link without claiming mail delivery',async()=>{
  state.request.mockResolvedValue({paymentId:'11111111-1111-4111-8111-111111111111',amountMinor:300,
    status:'succeeded',paid:true,receiptNumber:'RCP-123',
    accounting:{state:'succeeded',documentNumber:'200123',
      documentUrl:'https://app.payper.co.il/public/invoice_show/3650001?ak=opaque'}});
  render(<PosPayment/>);
  const link=await screen.findByRole('link',{name:'פתח והדפס חשבונית מס/קבלה רשמית'});
  expect(link).toHaveAttribute('href','https://app.payper.co.il/public/invoice_show/3650001?ak=opaque');
  expect(screen.queryByText(/נשלח.*דוא״ל/)).not.toBeInTheDocument();
});

test('a saved pending provider session cannot be reopened from the POS screen',async()=>{
  state.request.mockResolvedValue({paymentId:'11111111-1111-4111-8111-111111111111',amountMinor:300,
    status:'pending_provider',paid:false,canVerify:true});
  render(<PosPayment/>);
  expect(await screen.findByText('ממתין לתוצאת פלאקארד')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'המשך לניסיון התשלום הקיים'})).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'בדוק תוצאת תשלום'})).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'שמור סל ובדוק את הסכום בשרת'})).toBeNull();
});

test('saved checkout is looked up after the authenticated profile finishes loading',async()=>{
  const key='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  sessionStorage.setItem('pelecard.posPending.v1.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    JSON.stringify({requestKey:key,actorId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}));
  state.user=null;
  state.request.mockResolvedValue({paymentId:'11111111-1111-4111-8111-111111111111',amountMinor:300,
    status:'pending_provider',paid:false,canVerify:true});
  const result=render(<PosPayment/>);
  state.user={role:'admin',id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
  result.rerender(<PosPayment/>);
  await screen.findByText('ממתין לתוצאת פלאקארד');
  expect(state.request).toHaveBeenCalledWith(expect.anything(),{action:'status',requestKey:key});
});

test('approval preserves the checkout identity until an explicit new sale',async()=>{
  const actor=state.user.id;
  const key='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const shared=`shafan.standaloneCheckout.v1.${actor}`;
  sessionStorage.setItem(shared,JSON.stringify({actorId:actor,requestKey:key,cart:'{}'}));
  sessionStorage.setItem(`pelecard.posPending.v1.${actor}`,
    JSON.stringify({actorId:actor,requestKey:key}));
  state.request.mockResolvedValue({paymentId:'11111111-1111-4111-8111-111111111111',
    amountMinor:300,status:'succeeded',paid:true,receiptNumber:'RCP-LOCAL'});
  render(<PosPayment/>);
  const next=await screen.findByText('מכירה חדשה');
  expect(sessionStorage.getItem(shared)).toContain(key);
  fireEvent.click(next);
  expect(sessionStorage.getItem(shared)).toBeNull();
});
